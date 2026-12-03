import { clearScreenDown, cursorTo } from 'node:readline';
import { codingAgent } from './agent.mjs';
import { providerClient, redact } from './api.mjs';
import { startupBanner } from './banner.mjs';
import { configForModel, listModels } from './models.mjs';
import { workspace, workspaceDiff } from './workspace.mjs';

const commands = [
  ['/model [name]', 'Find and switch to a model'],
  ['/models', 'Print all models available from the API'],
  ['/status', 'Show the model, workspace, permissions and token counts'],
  ['/permissions [ask|read-only]', 'Set the session approval mode'],
  ['/diff', 'Show Git changes in the workspace'],
  ['/review [focus]', 'Review Git changes with the active model'],
  ['/new', 'Start a new conversation'],
  ['/clear', 'Clear the terminal display'],
  ['/help', 'Show slash commands'],
  ['/exit', 'Close the session'],
];
const aliases = { '/': '/help', '/reset': '/new', '/quit': '/exit' };
const commandChoices = commands.map(([syntax, description]) => ({
  name: syntax.split(' ')[0], arguments: syntax.includes(' '), description,
}));
const pageSize = 10;
const toolActivity = {
  list_files: 'Listing workspace files',
  search_files: 'Searching the workspace',
  read_file: 'Reading a file',
  edit_file: 'Preparing a file edit',
  create_file: 'Preparing a new file',
  run_command: 'Preparing a shell command',
};

function commandMenu() {
  return ['Commands', ...commands.map(([syntax, description]) => `  ${syntax.padEnd(30)}${description}`)].join('\n');
}

const modelLabel = ({ id, name, provider, family, tools }) =>
  [name === id ? id : `${name} (${id})`, family ?? provider, tools === false ? 'text only' : null].filter(Boolean).join(' · ');

const searchModels = (models, query) =>
  models.filter((model) => query.toLowerCase().split(/\s+/).every((word) => modelLabel(model).toLowerCase().includes(word)));

const count = (value) => value.toLocaleString('en-US', { maximumFractionDigits: 6 });

function tokenMeter() {
  const totals = { input: 0, output: 0, total: 0, credits: 0 };
  const known = { ...totals };
  let requests = 0;
  return {
    add(usage) {
      requests++;
      for (const field of Object.keys(totals)) {
        if (usage[field] === null) continue;
        totals[field] += usage[field];
        known[field]++;
      }
    },
    has(field) { return known[field] > 0; },
    show(field) {
      if (!requests) return '0';
      if (!known[field]) return '—';
      return (known[field] < requests ? '≥' : '') + count(totals[field]);
    },
  };
}

async function pickModel(models, start, selected, { ask, note }) {
  const exact = models.find((model) => [model.id, model.name].some((name) => name.toLowerCase() === start.toLowerCase()));
  if (exact && start) return exact;
  let query = start;
  let page = 0;
  while (true) {
    const matches = searchModels(models, query);
    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    const first = page * pageSize;
    note(`\nModels · ${matches.length} of ${models.length} · page ${page + 1}/${pages}${query ? ` · search: ${query}` : ''}`);
    if (!matches.length) note('  No matching models. Enter a different search or :all.');
    for (const [index, model] of matches.slice(first, first + pageSize).entries()) {
      note(`  ${String(first + index + 1).padStart(2)}  ${model.id === selected ? '●' : ' '}  ${modelLabel(model)}`);
    }
    note('  Number to select · text to search · :next · :prev · :all · Enter to cancel');
    const answer = (await ask('  Model › '))?.trim();
    if (!answer || answer === ':exit') return null;
    if (answer === ':next' || answer === ':prev') {
      page = Math.max(0, Math.min(pages - 1, page + (answer === ':next' ? 1 : -1)));
    } else if (/^\d+$/.test(answer)) {
      const model = matches[Number(answer) - 1];
      if (model) return model;
      note('Choose a number from the results.');
    } else {
      const direct = models.find((model) => model.id === answer);
      if (direct) return direct;
      query = answer === ':all' ? '' : answer;
      page = 0;
    }
  }
}

export async function runChat({ config, key, project, workspaceOptions, lockReadOnly, output, activity, compose, ask, show, note }) {
  const usage = tokenMeter();
  let current = config;
  let available = null;
  let activeModel = null;
  let projectMode = lockReadOnly ? 'read-only' : 'ask';
  let textOnly = false;
  const client = (toolsEnabled) => providerClient(current, key, {
    onUsage: usage.add,
    toolsEnabled,
    onTextOnly() {
      textOnly = true;
      activity?.pause();
      note('This model does not accept tool calls. Text chat is available.');
      activity?.resume('Requesting a text response');
    },
  });
  const agent = codingAgent({ complete: client(true), workspace: project, maxSteps: config.max_steps, key });
  const safe = (value) => redact(value, key);
  const catalog = async (refresh = false) => {
    if (available && !refresh) return available;
    note('Loading models from the gateway…');
    available = await listModels(config, key);
    if (!available.length) note('The gateway returned no models for this account.');
    return available;
  };
  const run = async (task, activeProject = project) => {
    note(`\nAskMe · ${safe(current.model)}`);
    const signal = activity?.begin('Connecting to the model');
    try {
      const answer = await agent.turn(task, (name) => {
        const label = Object.hasOwn(toolActivity, name) ? toolActivity[name] : 'Using a workspace tool';
        if (activity) {
          activity.pause();
          note(`  › ${label}`);
          activity.resume(label);
        } else {
          note(`  → ${safe(name)}`);
        }
      }, activeProject, {
        signal,
        onRequest: activity ? (step) => activity.stage(step ? 'Waiting for the model after the tool result' : 'Waiting for the model') : undefined,
        onText: activity?.text,
      });
      if (!activity?.finish(answer)) show(safe(answer));
      activity?.summary(true);
    } catch (error) {
      activity?.stop();
      activity?.summary(false);
      throw error;
    }
  };
  const permissions = async (argument) => {
    const choice = argument || (await ask(`  Permissions [ask / read-only] (${projectMode}) › `))?.trim();
    if (!choice || choice === projectMode) return;
    if (!['ask', 'read-only'].includes(choice)) throw new Error('Use /permissions ask or /permissions read-only.');
    if (lockReadOnly) throw new Error('This session started with --read-only. Open a new session to enable approvals.');
    project = await workspace(project.root, { ...workspaceOptions, readOnly: choice === 'read-only' });
    projectMode = choice;
    note(`Permissions: ${projectMode}.`);
  };
  const actions = {
    '/help': () => note(commandMenu()),
    '/model': async (argument) => {
      const models = await catalog();
      if (!models.length) return;
      const model = await pickModel(models, argument, current.model, { ask, note: (value) => note(safe(value)) });
      if (!model) return;
      activeModel = model;
      if (model.id === current.model) return;
      current = configForModel(config, model);
      textOnly = model.tools === false;
      agent.useClient(client(!textOnly));
      note(`Model selected: ${safe(modelLabel(model))}`);
    },
    '/models': async () => {
      const models = await catalog(true);
      if (!models.length) return;
      const groups = Map.groupBy(models, (model) => model.family ?? model.provider ?? '');
      const entries = [...groups].flatMap(([family, members]) => [
        ...(family ? [`\n${family}`] : []),
        ...members.map((model) => `  ${modelLabel({ ...model, family: undefined, provider: undefined })}`),
      ]);
      note(safe([`${models.length} available models`, ...entries].join('\n')));
    },
    '/status': () => note([
      `Workspace  ${safe(project.root)}`,
      `Model      ${safe(current.model)} (${current.wire_api})`,
      `Tools      ${textOnly ? 'text-only model' : projectMode}`,
      `Tokens     ${usage.show('total')} total · ${usage.show('input')} input · ${usage.show('output')} output`,
      ...(activeModel?.contextWindow ? [`Context    ${count(activeModel.contextWindow)} tokens capacity`] : []),
      ...(usage.has('credits') ? [`Credits    ${usage.show('credits')} used`] : []),
      'Usage is reported by the provider for this console session. — means unavailable.',
    ].join('\n')),
    '/permissions': permissions,
    '/diff': async () => show(safe(await workspaceDiff(project.root))),
    '/review': async (focus) => {
      const diff = await workspaceDiff(project.root, { review: true });
      if (diff === 'No uncommitted changes in this workspace.') {
        note(diff);
        return;
      }
      const readOnlyProject = await workspace(project.root, { ...workspaceOptions, readOnly: true });
      await run(`Review the uncommitted changes below. Report bugs and regressions with locations, highest severity first. ${focus ? `Focus: ${focus}\n` : ''}\nGit changes:\n${diff}`, readOnlyProject);
    },
    '/new': () => {
      agent.reset();
      note('New conversation started.');
    },
    '/clear': () => {
      cursorTo(output, 0, 0);
      clearScreenDown(output);
      output.write(startupBanner(output));
    },
  };

  note(`Workspace  ${safe(project.root)}\nRequests send selected project content to the configured API.`);
  while (true) {
    const mode = textOnly ? 'Text only' : projectMode === 'ask' ? 'Ask before changes' : 'Read only';
    const tokenValue = usage.show('total') + (usage.has('credits') ? ` · ${usage.show('credits')} credits` : '');
    const line = (await compose({ model: safe(current.model), tokens: tokenValue, mode, commands: commandChoices }))?.trim();
    if (line == null) return;
    if (!line) continue;
    try {
      if (line.startsWith('/')) {
        const [name] = line.split(/\s+/, 1);
        const command = Object.hasOwn(aliases, name) ? aliases[name] : name;
        if (command === '/exit') return;
        if (!Object.hasOwn(actions, command)) throw new Error('Unknown slash command. Enter / to browse commands.');
        await actions[command](line.slice(name.length).trim());
      } else {
        await run(line);
      }
    } catch (error) {
      note(safe(error.message));
    }
  }
}
