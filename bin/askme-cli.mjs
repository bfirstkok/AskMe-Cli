#!/usr/bin/env node
import { stdin, stdout, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { codingAgent } from '../src/agent.mjs';
import { createActivity } from '../src/activity.mjs';
import { providerClient, checkTools, redact, requestJson, terminalText } from '../src/api.mjs';
import { startupBanner } from '../src/banner.mjs';
import { runChat } from '../src/chat.mjs';
import { createComposer } from '../src/composer.mjs';
import { configPath, defaultKeyEnv, initConfig, loadConfig } from '../src/config.mjs';
import { windowsCredentials } from '../src/credentials.mjs';
import { askMeOrigin } from '../src/models.mjs';
import { workspace } from '../src/workspace.mjs';

const help = `askme-cli — local coding assistant with a configurable API

Usage:
  askme-cli [chat] [--cwd DIR] [--read-only]
  askme-cli run [--cwd DIR] [--read-only] "your task"
  askme-cli check [--config FILE]
  askme-cli login [--config FILE]
  askme-cli logout [--config FILE]
  askme-cli config path [--config FILE]
  askme-cli config init --base-url URL --model MODEL [--wire-api PROTOCOL]

All commands accept --config FILE. Enter / in chat to browse commands.
`;
const configHelp = `askme-cli config init --base-url URL --model MODEL
  --config FILE   config file location
  --wire-api API  chat-completions (default) or responses
  --models-url URL  optional catalog endpoint on the same API host
  --key-env NAME  bearer key environment variable (default: ${defaultKeyEnv})
  --no-auth       connect without a bearer key
Use a base URL with the provider's prefix (for example, https://api.example.com/v1).
`;

const genericOptions = { help: { type: 'boolean', short: 'h' }, config: { type: 'string' } };
const workOptions = { ...genericOptions, cwd: { type: 'string' }, 'read-only': { type: 'boolean' } };
const parse = (args, options = genericOptions) => parseArgs({ args, options, allowPositionals: true });
const show = (value) => stdout.write(terminalText(value) + '\n');
const note = (value) => stderr.write(terminalText(value) + '\n');

async function promptForKey() {
  // Readline with no output handles editing without printing keystrokes.
  const input = createInterface({ input: stdin, terminal: true, historySize: 0 });
  const closed = new AbortController();
  input.once('close', () => closed.abort());
  input.once('SIGINT', () => input.close());
  stderr.write('API key (input hidden): ');
  try {
    const key = (await input.question('', { signal: closed.signal })).trim();
    if (!key) throw new Error('No API key entered. Run askme-cli again to retry.');
    return key;
  } catch (error) {
    if (closed.signal.aborted) throw new Error('API key entry canceled.');
    throw error;
  } finally {
    input.close();
    stderr.write('\n');
  }
}

async function resolveApiKey(config, { credentials, interactive, login }) {
  if (config.api_key_env === null) return undefined;
  if (!login) {
    const existing = process.env[config.api_key_env]?.trim();
    if (existing) return existing;
    const saved = await credentials?.load().catch((error) => {
      if (!interactive) throw error;
      note('The saved API key could not be opened. Enter a key to replace it.');
      return undefined;
    });
    if (saved) return saved;
  }
  if (!interactive) {
    throw new Error(`Set ${config.api_key_env} for non-interactive use, or open askme-cli in a terminal to enter the key.`);
  }
  const key = await promptForKey();
  if (!credentials) return key;

  const askme = askMeOrigin(config.base_url);
  if (askme) {
    try {
      await requestJson(askme + '/api/v1/chat-api/me', key, config.timeout_ms);
    } catch (error) {
      if (error.status === 401) throw new Error('AskMe rejected this key. Run askme-cli login and enter an active key.');
      throw error;
    }
  }
  try {
    await credentials.save(key);
    note('API key saved for this Windows account.');
  } catch (error) {
    if (login) throw new Error('Could not save the API key in the Windows credential store.');
    note('Windows could not save the API key. It will be used for this session.');
  }
  return key;
}

async function main(argv) {
  const [command = 'chat', ...args] = argv[0]?.startsWith('-') && !['-h', '--help'].includes(argv[0])
    ? ['chat', ...argv] : argv;
  if (command === '--help' || command === '-h' || command === 'help') {
    if (stdout.isTTY) stdout.write(startupBanner(stdout));
    show(help);
    return;
  }
  if (command === 'config') {
    const [action, ...rest] = args;
    if (!action || action === '--help' || action === '-h') {
      show(configHelp);
      return;
    }
    if (action !== 'init' && action !== 'path') throw new Error('Use askme-cli config init or askme-cli config path.');
    const options = action === 'path' ? genericOptions : {
      ...genericOptions, 'base-url': { type: 'string' }, model: { type: 'string' },
      'key-env': { type: 'string' }, 'no-auth': { type: 'boolean' }, 'wire-api': { type: 'string' },
      'models-url': { type: 'string' },
    };
    const { values, positionals } = parse(rest, options);
    if (values.help) {
      show(action === 'init' ? configHelp : 'askme-cli config path [--config FILE]');
      return;
    }
    if (positionals.length) throw new Error('Unexpected argument for config.');
    const file = configPath(values.config);
    if (action === 'path') {
      show(file);
      return;
    }
    if (values['no-auth'] && values['key-env']) throw new Error('Choose either --no-auth or --key-env.');
    await initConfig(file, {
      base_url: values['base-url'], model: values.model,
      api_key_env: values['no-auth'] ? null : values['key-env'],
      wire_api: values['wire-api'],
      models_url: values['models-url'],
    });
    show(`Config saved to ${file}`);
    return;
  }

  if (!['check', 'chat', 'run', 'login', 'logout'].includes(command)) throw new Error('Unknown command. Run askme-cli --help.');
  const { values, positionals } = parse(args, ['chat', 'run'].includes(command) ? workOptions : genericOptions);
  if (values.help) {
    show(help);
    return;
  }
  const prompt = positionals.join(' ').trim();
  if (command === 'run' && !prompt) throw new Error('Provide a task for askme-cli run.');
  if (command !== 'run' && positionals.length) throw new Error(`Unexpected argument for askme-cli ${command}.`);
  const interactive = Boolean(stdin.isTTY && stderr.isTTY);
  if (command === 'chat' && stderr.isTTY) stderr.write(startupBanner(stderr));
  if (command === 'chat' && !interactive) throw new Error('Chat needs an interactive terminal. Use askme-cli run for scripts.');

  const config = await loadConfig(configPath(values.config));
  const credentials = windowsCredentials(config);
  if (command === 'logout') {
    show(await credentials?.remove() ? 'Saved API key removed.' : 'No saved API key for this gateway.');
    return;
  }
  const login = command === 'login';
  if (login && !credentials) throw new Error('Saved login requires Windows and a gateway with API-key authentication.');
  const key = await resolveApiKey(config, { credentials, interactive, login });
  if (login) return;
  if (command === 'check') {
    await checkTools(providerClient(config, key));
    show(`Connected: ${redact(config.model, key)} completed a tool call and used its result.`);
    return;
  }

  const readOnly = Boolean(values['read-only'] || !interactive);
  const activity = command === 'chat' ? createActivity(stdin, stderr, stdout, key) : null;
  const ask = async (question) => {
    const input = createInterface({ input: stdin, output: stderr, terminal: true });
    const closed = new AbortController();
    input.once('close', () => closed.abort());
    try {
      return await input.question(question, { signal: closed.signal });
    } catch (error) {
      if (closed.signal.aborted || error.code === 'ERR_USE_AFTER_CLOSE') return null;
      throw error;
    } finally {
      input.close();
    }
  };
  const approve = async (label, preview) => {
    activity?.pause();
    note(`\nApproval required · ${label}\n${redact(preview, key)}`);
    let accepted = false;
    try {
      const answer = await ask('Approve? [y/N] ');
      accepted = /^(y|yes)$/i.test(answer?.trim() ?? '');
      return accepted;
    } finally {
      activity?.resume(!accepted ? 'Continuing without approval' : label === 'Run command' ? 'Running the command' : 'Saving the file');
    }
  };
  const workspaceOptions = { approve, readOnly, key, keyName: config.api_key_env };
  const project = await workspace(values.cwd ?? process.cwd(), workspaceOptions);
  if (command === 'run') {
    if (!interactive) note('Running in read-only mode because there is no interactive terminal.');
    const agent = codingAgent({ complete: providerClient(config, key), workspace: project, maxSteps: config.max_steps, key });
    const answer = await agent.turn(prompt, (name) => note(`→ ${redact(name, key)}`));
    show(redact(answer, key));
    return;
  }
  const compose = createComposer(stdin, stderr, (message) => {
    const [first, ...continuation] = redact(message, key).trim().split('\n');
    note([`  You  ${first}`, ...continuation.map((line) => `       ${line}`)].join('\n'));
  });
  try {
    await runChat({ config, key, project, workspaceOptions, lockReadOnly: readOnly, output: stderr, activity, compose, ask, show, note });
  } finally {
    // Close this process's console input handle, including pending reads on Windows.
    stdin.destroy();
  }
  if (process.platform === 'win32') {
    await Promise.all([stdout, stderr].map((stream) => new Promise((resolve) => stream.write('', resolve))));
    process.exit();
  }
}

main(process.argv.slice(2)).catch((error) => {
  note(`askme-cli: ${error.message}`);
  process.exitCode = 1;
});
