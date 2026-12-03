import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { codingAgent } from '../src/agent.mjs';
import { createActivity } from '../src/activity.mjs';
import { providerClient } from '../src/api.mjs';
import { startupBanner } from '../src/banner.mjs';
import { runChat } from '../src/chat.mjs';
import { renderComposer } from '../src/composer.mjs';
import { validateConfig } from '../src/config.mjs';
import { askMeFamily, configForModel, modelsEndpoint } from '../src/models.mjs';
import { chatStream, responsesStream } from '../src/stream.mjs';
import { workspace, workspaceDiff } from '../src/workspace.mjs';

const exec = promisify(execFile);
const bin = fileURLToPath(new URL('../bin/askme-cli.mjs', import.meta.url));
const key = 'mock-bearer-token';
const model = 'fixture-model';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'askme-cli-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function provider(t, steps, wireApi = 'chat-completions') {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const action = steps[requests.length];
      requests.push(data);
      assert.equal(request.url, wireApi === 'responses' ? '/v1/responses' : '/v1/chat/completions');
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      assert.equal(data.model, model);
      const message = action(data);
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(wireApi === 'responses' ? { output: message } : { choices: [{ message }] }));
    } catch (error) {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

function call(id, name, args) {
  return { content: null, tool_calls: [
    { id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
  ] };
}

test('startup banner renders the company wordmark and fits narrow terminals', () => {
  const full = startupBanner({ isTTY: true, columns: 80 }).split('\n');
  assert.match(full.slice(0, 7).join('\n'), /^[ ▀▄█\n]+$/u);
  assert.ok(full.slice(0, 7).every((row) => row.length <= 64));
  assert.equal(full[7], 'AskMe Solutions & Consultants Co., Ltd.');
  assert.equal(startupBanner({ isTTY: true, columns: 40 }), 'AskMe CLI\n');
});

test('composer aligns the message box, handles Unicode wrapping, and displays its slash menu', () => {
  const status = {
    model: 'gpt-6.1-sol', tokens: '42', mode: 'Read only',
    commands: [{ name: '/model', description: 'Choose model' }, { name: '/status', description: 'Show status' }],
  };
  const screen = renderComposer({ columns: 80, rows: 24 }, status);
  const width = screen.lines[0].length;
  assert.ok(screen.lines.slice(1, 5).every((line) => line.length === width));
  assert.ok(screen.lines.every((line) => line.length < 80));
  assert.match(screen.lines[5], /MODEL gpt-6.1-sol · TOKENS 42 · Read only/);
  const draft = 'ก้🙂\ninput';
  const typed = renderComposer({ columns: 40, rows: 24 }, status, { draft, cursor: draft.length });
  assert.equal(typed.row, 2);
  assert.equal(typed.column, 11);
  const thai = renderComposer({ columns: 40, rows: 24 }, status, { draft, cursor: 4 });
  assert.equal(thai.column, 9);
  const menu = renderComposer({ columns: 80, rows: 24 }, status, { draft: '/', cursor: 1, selected: 1 });
  assert.match(menu.lines.join('\n'), /› \/status +Show status/);
});

test('terminal activity shows a working state, masks a split secret, and handles Escape', () => {
  const input = Object.assign(new EventEmitter(), {
    setRawMode(value) { this.isRaw = value; },
    resume() {}, pause() {},
  });
  const screen = [];
  const replies = [];
  const activity = createActivity(input, { columns: 80, write: (text) => screen.push(text) },
    { write: (text) => replies.push(text) }, key);
  const signal = activity.begin('Waiting for the model');
  try {
    assert.match(screen.join(''), /Waiting for the model · 0s · Esc to cancel/);
    activity.text(`Before ${key.slice(0, 5)}`);
    activity.text(`${key.slice(5)} after`);
    assert.equal(activity.finish(`Before ${key} after`), true);
    assert.equal(replies.join(''), 'Before [redacted] after\n');
    assert.equal(signal.aborted, false);
    const next = activity.begin('Reading a file');
    input.emit('keypress', '\x1b', { name: 'escape' });
    assert.equal(next.aborted, true);
  } finally {
    activity.stop();
  }
  assert.equal(input.isRaw, false);
});

test('stream parsers display only output text and reconstruct tool calls and usage', async () => {
  const frames = (...messages) => Buffer.from(messages.map((value) =>
    `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`).join(''));
  const text = [];
  const finished = { output: [{ type: 'message', content: [{ type: 'output_text', text: 'สวัสดี' }] }], usage: { total_tokens: 7 } };
  const encoded = frames(
    { type: 'response.reasoning_summary_text.delta', delta: 'hidden' },
    { type: 'response.output_text.delta', delta: 'สวัสดี' },
    { type: 'response.completed', response: finished },
  );
  assert.deepEqual(await responsesStream([...encoded].map((byte) => Buffer.from([byte])), (part) => text.push(part)), finished);
  const chat = await chatStream([frames(
    { choices: [{ delta: { content: 'Ready' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', type: 'function', thought_signature: 'fixture', function: { name: 'read_file', arguments: '{"pa' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"test.txt"}' } }] }, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { credits_used: 2 } },
    '[DONE]',
  )], (part) => text.push(part));
  assert.deepEqual(text, ['สวัสดี', 'Ready']);
  assert.equal(chat.usage.credits_used, 2);
  assert.deepEqual(chat.choices[0].message.tool_calls[0], {
    id: 'call', type: 'function', thought_signature: 'fixture', function: { name: 'read_file', arguments: '{"path":"test.txt"}' },
  });
});

test('Windows saves only an encrypted key, reuses it in another process, and scopes it to the gateway', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const root = await fixture(t);
  const moduleUrl = new URL('../src/credentials.mjs', import.meta.url).href;
  const useStore = (operation, domain = 'https://askme-fixture.example/v1') =>
    exec(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { windowsCredentials } from ${JSON.stringify(moduleUrl)};
      const store = windowsCredentials({ base_url: ${JSON.stringify(domain)}, api_key_env: 'TEST_ASKME_CLI_TOKEN' });
      ${operation}
    `], { env: { ...process.env, LOCALAPPDATA: root, TEST_ASKME_CLI_TOKEN: key } });

  await useStore('await store.save(process.env.TEST_ASKME_CLI_TOKEN);');
  const directory = join(root, 'AskMeCli', 'credentials');
  const files = await readdir(directory);
  assert.equal(files.length, 1);
  assert.match(files[0], /\.dpapi$/);
  assert.equal((await readFile(join(directory, files[0]))).includes(Buffer.from(key)), false);
  await useStore('assert.equal(await store.load(), process.env.TEST_ASKME_CLI_TOKEN);');
  await useStore('assert.equal(await store.load(), undefined);', 'https://other-fixture.example/v1');
  await useStore("await store.save('replacement'); assert.equal(await store.load(), 'replacement');");
  await useStore('assert.equal(await store.remove(), true); assert.equal(await store.load(), undefined);');
});

test('CLI creates config, checks actual tool calling, and reads a workspace in one-shot mode', async (t) => {
  const root = await fixture(t);
  const api = await provider(t, [
    ({ tools, messages }) => {
      assert.deepEqual(tools.map((tool) => tool.function.name), ['connection_test']);
      assert.equal(messages.length, 1);
      return call('health', 'connection_test', { ready: true });
    },
    ({ messages }) => {
      assert.deepEqual(messages.at(-1), { role: 'tool', tool_call_id: 'health', content: '{"ok":true}' });
      return { content: 'Connection verified.' };
    },
    ({ tools, messages }) => {
      assert.deepEqual(tools.map((tool) => tool.function.name), ['list_files', 'search_files', 'read_file']);
      assert.equal(messages.at(-1).content, 'อ่านไฟล์ให้หน่อย');
      return call('read', 'read_file', { path: 'hello.txt' });
    },
    ({ messages }) => {
      assert.match(JSON.parse(messages.at(-1).content).content, /1: สวัสดี/);
      return { content: 'อ่านไฟล์แล้ว' };
    },
  ]);
  await writeFile(join(root, 'hello.txt'), 'สวัสดี\n');
  const config = join(root, 'config', 'askme-cli.local.json');
  const cli = (...args) => exec(process.execPath, [bin, ...args, '--config', config], {
    cwd: root, env: { ...process.env, TEST_ASKME_CLI_TOKEN: key },
  });
  await cli('config', 'init', '--base-url', api.base, '--model', model, '--key-env', 'TEST_ASKME_CLI_TOKEN');
  assert.equal(JSON.parse(await readFile(config)).api_key_env, 'TEST_ASKME_CLI_TOKEN');
  assert.doesNotMatch(await readFile(config, 'utf8'), new RegExp(key));
  await assert.rejects(() => cli('config', 'init', '--base-url', api.base, '--model', model), /already exists/);
  const envWithoutKey = { ...process.env };
  delete envWithoutKey.TEST_ASKME_CLI_TOKEN;
  await assert.rejects(() => exec(process.execPath, [bin, 'check', '--config', config], {
    cwd: root, env: envWithoutKey,
  }), /Set TEST_ASKME_CLI_TOKEN for non-interactive use/);
  assert.match((await cli('check')).stdout, /completed a tool call/);
  assert.match((await cli('run', 'อ่านไฟล์ให้หน่อย')).stdout, /อ่านไฟล์แล้ว/);
  assert.equal(api.requests.length, 4);
});

test('Responses protocol returns function results and replays reasoning items', async (t) => {
  const root = await fixture(t);
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'fixture' };
  const invocation = { type: 'function_call', call_id: 'call_fixture', name: 'connection_test', arguments: '{"ready":true}' };
  const api = await provider(t, [
    (request) => {
      assert.equal(request.store, false);
      assert.deepEqual(request.include, ['reasoning.encrypted_content']);
      assert.equal(request.tools[0].name, 'connection_test');
      assert.equal(request.input[0].role, 'user');
      return [reasoning, invocation];
    },
    ({ input }) => {
      assert.deepEqual(input.slice(1), [
        reasoning, invocation, { type: 'function_call_output', call_id: 'call_fixture', output: '{"ok":true}' },
      ]);
      return [{ type: 'message', content: [{ type: 'output_text', text: 'Checked with Responses.' }] }];
    },
  ], 'responses');
  const config = join(root, 'askme-cli.local.json');
  const cli = (...args) => exec(process.execPath, [bin, ...args, '--config', config], {
    cwd: root, env: { ...process.env, TEST_ASKME_CLI_TOKEN: key },
  });
  await cli('config', 'init', '--base-url', api.base, '--model', model, '--wire-api', 'responses',
    '--key-env', 'TEST_ASKME_CLI_TOKEN');
  assert.equal(JSON.parse(await readFile(config)).wire_api, 'responses');
  assert.match((await cli('check')).stdout, /completed a tool call/);
});

test('AskMe routes its API-key catalog, GPT tools and other providers to documented endpoints', () => {
  const base = 'https://myai.askme.co.th';
  const config = validateConfig({ base_url: base + '/api/v1/proxy/openai/v1', model, wire_api: 'responses' });
  assert.equal(modelsEndpoint(config), base + '/api/v1/chat-api/models');
  assert.equal(configForModel(config, { id: 'gpt-6.1-sol' }).wire_api, 'responses');
  assert.equal(configForModel(config, { id: 'claude-sonnet-4-6' }).base_url, base + '/api/v1/chat-api');
  assert.equal(configForModel(config, { id: 'gemini-3.1-pro' }).wire_api, 'chat-completions');
});

test('AskMe model families recognize gateway identifiers and specialist assistants', () => {
  const families = {
    'gpt-6.2-astra': 'GPT', 'claude-fable-5-2': 'Claude', 'gemini-4-hydrogen': 'Gemini',
    'deepseek-v4-flash': 'DeepSeek', 'qwen4-max': 'Qwen', sonar: 'Perplexity', 'grok-4.3': 'Grok',
    'kimi-k3.1-pro': 'Kimi', 'seed-2-0-code-preview-260328': 'Seed', 'ZHIPU/GLM-5.3': 'GLM',
    'Llama-4-Maverick-17B-128E-Instruct-FP8': 'Llama',
    'AskMe-Local-Mini': 'ผู้ช่วยเฉพาะทาง', 'ksam-reports': 'ผู้ช่วยเฉพาะทาง',
  };
  for (const [id, family] of Object.entries(families)) assert.equal(askMeFamily(id), family);
  assert.equal(askMeFamily('unknown-model'), undefined);
});

test('chat searches a 60-model catalog, switches models, keeps transcript and displays real token usage', async (t) => {
  const root = await fixture(t);
  const models = Array.from({ length: 60 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    return { id: 'model-' + number, display_name: 'Model ' + number, owned_by: 'askme' };
  });
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/v1/models') {
        assert.equal(request.method, 'GET');
        requests.push('catalog');
        response.end(JSON.stringify({ object: 'list', data: models }));
        return;
      }
      assert.equal(request.url, '/v1/responses');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(data.model);
      if (data.model === 'model-59') {
        assert.deepEqual(data.input.slice(1, -1), [
          { role: 'user', content: 'first task' }, { role: 'assistant', content: 'reply from fixture-model' },
        ]);
      }
      response.end(JSON.stringify({
        output: [{ type: 'message', content: [{ type: 'output_text', text: `reply from ${data.model}` }] }],
        usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
      }));
    } catch (error) {
      response.writeHead(400);
      response.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const config = validateConfig({ base_url: `http://127.0.0.1:${server.address().port}/v1`, model, wire_api: 'responses' });
  const workspaceOptions = { readOnly: true, approve: () => false, key };
  const project = await workspace(root, workspaceOptions);
  const choices = ['/', 'first task', '/model', 'Model 59', '1', 'second task', '/status', '/exit'];
  const printed = [];
  const record = (text) => printed.push(text);
  await runChat({
    config, key, project, workspaceOptions, lockReadOnly: true, output: { columns: 90 },
    compose: (status) => {
      record(renderComposer({ columns: 90 }, status).lines.join('\n'));
      return choices.shift();
    },
    ask: (question) => { record(question); return choices.shift(); }, show: record, note: record,
  });
  assert.deepEqual(requests, [model, 'catalog', 'model-59']);
  assert.equal(choices.length, 0);
  const transcript = printed.join('\n');
  assert.match(transcript, /Find and switch to a model/);
  assert.match(transcript, /60 of 60/);
  assert.match(transcript, /1 of 60/);
  assert.match(transcript, /MODEL model-59.*TOKENS 20/);
  assert.match(transcript, /20 total · 14 input · 6 output/);
});

test('Git review excludes credential files from the diff sent to the model', async (t) => {
  const root = await fixture(t);
  await exec('git', ['init', '-q'], { cwd: root });
  await writeFile(join(root, 'app.txt'), 'pending change\n');
  await writeFile(join(root, '.env.local'), 'private setting\n');
  await exec('git', ['add', '--', 'app.txt', '.env.local'], { cwd: root });
  assert.match(await workspaceDiff(root), /private setting/);
  const review = await workspaceDiff(root, { review: true });
  assert.match(review, /pending change/);
  assert.doesNotMatch(review, /private setting|\.env\.local/);
});

test('agent applies approved edits, runs a shell command, and remembers conversation context', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'app.txt'), '\uFEFFone\r\ntwo\r\n');
  const api = await provider(t, [
    () => call('edit', 'edit_file', { path: 'app.txt', old_text: 'one\ntwo', new_text: 'three\nfour' }),
    ({ messages }) => {
      assert.equal(JSON.parse(messages.at(-1).content).edited, 'app.txt');
      return call('create', 'create_file', { path: 'new.txt', content: 'created\n' });
    },
    ({ messages }) => {
      assert.equal(JSON.parse(messages.at(-1).content).created, 'new.txt');
      return call('verify', 'run_command', { command: 'node -e "console.log(50+2)"' });
    },
    ({ messages }) => {
      const output = JSON.parse(messages.at(-1).content);
      assert.equal(output.exit_code, 0, output.stderr || output.error);
      assert.match(output.stdout, /52/);
      return { content: 'Updated app.txt and verified the command.' };
    },
    ({ messages }) => {
      assert.equal(messages.at(-2).content, 'Updated app.txt and verified the command.');
      return { content: 'The result was 52.' };
    },
  ]);
  const approvals = [];
  const project = await workspace(root, { key, keyName: 'TEST_ASKME_CLI_TOKEN', approve(label, preview) {
    approvals.push([label, preview]);
    return true;
  } });
  const complete = providerClient(validateConfig({ base_url: api.base, model }), key);
  const { turn } = codingAgent({ complete, workspace: project, maxSteps: 5, key });
  assert.match(await turn('Update the app and verify.'), /verified/);
  assert.equal(await readFile(join(root, 'app.txt'), 'utf8'), '\uFEFFthree\r\nfour\r\n');
  assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'created\n');
  assert.deepEqual(approvals.map(([label]) => label), ['Edit file', 'Create file', 'Run command']);
  assert.match(approvals[0][1], /- one\n- two\n\+ three\n\+ four/);
  assert.match(await turn('What was the result?'), /52/);
});

test('workspace tools respect denied actions, reject unsafe paths, and omit common secret files', async (t) => {
  const root = await fixture(t);
  const repo = join(root, 'repo');
  await mkdir(repo);
  await writeFile(join(root, 'outside.txt'), 'outside');
  await writeFile(join(repo, '.env.local'), 'needle');
  await writeFile(join(repo, 'app.txt'), 'needle\n');
  await symlink(root, join(repo, 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  const project = await workspace(repo, { approve: () => false });
  const tool = async (name, args) => JSON.parse(await project.call(name, JSON.stringify(args)));
  assert.deepEqual((await tool('list_files', {})).files, ['app.txt']);
  assert.deepEqual((await tool('search_files', { query: 'needle' })).matches.map(({ path }) => path), ['app.txt']);
  assert.match((await tool('read_file', { path: '../outside.txt' })).error, /relative/);
  assert.match((await tool('read_file', { path: 'outside/outside.txt' })).error, /links/);
  assert.match((await tool('read_file', { path: '.env.local' })).error, /relative/);
  assert.equal((await tool('edit_file', { path: 'app.txt', old_text: 'needle', new_text: 'new' })).denied, true);
  assert.equal(await readFile(join(repo, 'app.txt'), 'utf8'), 'needle\n');
  assert.equal((await tool('run_command', { command: 'echo test' })).denied, true);
  assert.match((await tool('read_file', { path: 'app.txt', start_line: 0 })).error, /Invalid argument/);
});
