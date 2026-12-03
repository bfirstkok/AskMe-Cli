import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultKeyEnv = 'ASKME_CLI_API_KEY';

export function configPath(override) {
  const specified = override ?? process.env.ASKME_CLI_CONFIG ?? process.env.CODEWORK_CONFIG;
  if (specified) return resolve(specified);
  const current = join(homedir(), '.askme-cli', 'config.json');
  const previous = join(homedir(), '.codework', 'config.json');
  const local = fileURLToPath(new URL('../askme-cli.local.json', import.meta.url));
  return [current, previous, local].find((file) => existsSync(file)) ?? current;
}

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a nonempty string.`);
  return value.trim();
}

function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function validateConfig(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Config must be a JSON object.');
  const url = new URL(requiredText(data.base_url, 'base_url'));
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTP(S) API base URL without credentials, query parameters, or fragments.');
  }
  const keyEnv = data.api_key_env === undefined ? defaultKeyEnv : data.api_key_env;
  if (keyEnv !== null && (typeof keyEnv !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(keyEnv))) {
    throw new Error('api_key_env must be an environment variable name or null.');
  }
  if (keyEnv && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Use HTTPS for authenticated endpoints outside localhost.');
  }
  const wireApi = data.wire_api ?? 'chat-completions';
  if (!['chat-completions', 'responses'].includes(wireApi)) {
    throw new Error('wire_api must be chat-completions or responses.');
  }
  const modelsUrl = data.models_url === undefined ? undefined : new URL(requiredText(data.models_url, 'models_url'));
  if (modelsUrl && (modelsUrl.origin !== url.origin || modelsUrl.username || modelsUrl.password || modelsUrl.hash)) {
    throw new Error('models_url must use the same origin as base_url and contain no credentials or fragment.');
  }
  return {
    base_url: url.href.replace(/\/+$/, ''),
    model: requiredText(data.model, 'model'),
    api_key_env: keyEnv,
    wire_api: wireApi,
    ...(modelsUrl && { models_url: modelsUrl.href }),
    max_steps: integer(data.max_steps ?? 12, 'max_steps', 1, 30),
    timeout_ms: integer(data.timeout_ms ?? 90000, 'timeout_ms', 1000, 300000),
  };
}

export async function loadConfig(file) {
  try {
    const raw = await readFile(file, 'utf8');
    let data;
    try {
      data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Expected valid JSON.');
    }
    return validateConfig(data);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Config missing at ${file}. Run askme-cli config init --help.`);
    throw new Error(`Config error at ${file}: ${error instanceof TypeError ? 'Invalid API base URL.' : error.message}`);
  }
}

export async function initConfig(file, data) {
  const config = validateConfig(data);
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Config already exists. Edit ${file} to update it.`);
    throw error;
  }
}
