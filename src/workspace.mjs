import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, lstat, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { promisify, TextDecoder } from 'node:util';
import { functionTool, redact } from './api.mjs';

const exec = promisify(execFile);
const maxFileSize = 1024 * 1024;
const maxReplySize = 12000;
const maxScannedFiles = 5000;
const maxScannedDirectories = 1000;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const ignored = new Set([
  '.git', '.hg', '.svn', '.ssh', '.aws', '.envrc', '.npmrc', '.netrc', '.pypirc', '.codex', '.askme-cli', '.codework',
  '.venv', '.next', 'node_modules', '__pycache__', 'dist', 'build', 'coverage', 'vendor',
  'askme-cli.local.json', 'codework.local.json', 'credentials.json', 'secrets.json',
]);

export async function workspaceDiff(root, { review = false } = {}) {
  const git = async (...args) => (await exec('git', ['--no-pager', '-C', root, ...args], {
    windowsHide: true, timeout: 12000, maxBuffer: 4 * maxFileSize,
  })).stdout;
  await git('rev-parse', '--is-inside-work-tree').catch(() => {
    throw new Error('Git diff is available inside a Git working tree with Git installed.');
  });
  const context = ['--no-ext-diff', '--no-textconv', '--color=never'];
  const visiblePaths = review ? ['.', ...[...ignored, '.env*', '*.key', '*.pem', '*.pfx', '*.p12', '*.dpapi']
    .map((pattern) => `:(exclude,glob,icase)**/${pattern}`)] : ['.'];
  const head = await git('rev-parse', '--verify', 'HEAD').then(() => true, () => false);
  const [tracked, staged, untracked] = await Promise.all([
    git('diff', ...context, ...(head ? ['HEAD'] : []), '--', ...visiblePaths),
    head ? '' : git('diff', ...context, '--cached', '--', ...visiblePaths),
    git('-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard', '--', ...visiblePaths),
  ]);
  const changes = [staged.trimEnd(), tracked.trimEnd(), untracked.trimEnd() && `Untracked files:\n${untracked.trimEnd()}`].filter(Boolean);
  return changes.length ? shorten(changes.join('\n\n'), 40000) : 'No uncommitted changes in this workspace.';
}

function blocked(name) {
  const lower = name.toLowerCase();
  return ignored.has(lower) || /^\.env(?:[.-]|$)/.test(lower) || /\.(?:key|pem|pfx|p12|dpapi)$/.test(lower);
}

function pathParts(path) {
  const parts = path.split(/[\\/]/);
  if (isAbsolute(path) || parts.some((part) =>
    !part || part === '..' || /[:<>|?*"\x00-\x1f]/.test(part) ||
    (part !== '.' && /[. ]$/.test(part)) ||
    (process.platform === 'win32' && /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) ||
    blocked(part))) {
    throw new Error('Use a relative workspace path to a regular project file.');
  }
  return parts.filter((part) => part !== '.');
}

async function safePath(root, path, allowMissing = false) {
  const parts = pathParts(path);
  let target = root;
  for (const [index, part] of parts.entries()) {
    target = join(target, part);
    const info = await lstat(target).catch((error) => {
      if (allowMissing && index === parts.length - 1 && error.code === 'ENOENT') return null;
      throw error;
    });
    if (info?.isSymbolicLink()) throw new Error('Symbolic links and junctions are excluded.');
  }
  return target;
}

async function textFile(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size > maxFileSize) throw new Error('Choose a text file smaller than 1 MiB.');
  const bytes = await readFile(file);
  if (bytes.includes(0) || bytes.length > maxFileSize) throw new Error('Choose a text file smaller than 1 MiB.');
  try {
    return { source: utf8.decode(bytes), mode: info.mode & 0o777 };
  } catch {
    throw new Error('The file must use UTF-8 encoding.');
  }
}

function displayPath(root, file) {
  return relative(root, file).split(/[\\/]/).join('/');
}

async function visitFiles(directory, visit) {
  const pending = [directory];
  let fileCount = 0;
  let directoryCount = 0;
  while (pending.length) {
    if (++directoryCount > maxScannedDirectories) return true;
    const entries = await readdir(pending.pop(), { withFileTypes: true });
    entries.sort((first, second) => first.name.localeCompare(second.name));
    const directories = [];
    for (const entry of entries) {
      if (blocked(entry.name) || entry.isSymbolicLink()) continue;
      const file = join(entry.parentPath, entry.name);
      if (entry.isDirectory()) directories.push(file);
      if (entry.isFile() && (++fileCount > maxScannedFiles || await visit(file))) return true;
    }
    pending.push(...directories.reverse());
  }
  return false;
}

function shorten(value, size = maxReplySize) {
  return value.length > size ? value.slice(0, size) + '\n[output truncated]' : value;
}

const string = { type: 'string' };
const line = { type: 'integer', minimum: 1 };
const toolDefinitions = [
  functionTool('list_files', 'List files recursively under a relative directory. Use "." for the workspace root.', { path: string }, []),
  functionTool('search_files', 'Find a case-insensitive literal string in workspace files.', { query: string, path: string }, ['query']),
  functionTool('read_file', 'Read a UTF-8 project file with inclusive one-based line numbers.', {
    path: string, start_line: line, end_line: line,
  }, ['path']),
  functionTool('edit_file', 'Replace exactly one occurrence of old_text in an existing UTF-8 file. Approval is required.', {
    path: string, old_text: string, new_text: string,
  }),
  functionTool('create_file', 'Create a UTF-8 file in an existing directory without overwriting. Approval is required.', {
    path: string, content: string,
  }),
  functionTool('run_command', 'Run a command from the workspace. Approval is required for each command.', { command: string }),
];

function validateArgs(args, schema) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected a JSON object for tool arguments.');
  for (const name of schema.required) {
    if (!Object.hasOwn(args, name)) throw new Error(`Missing argument: ${name}`);
  }
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, name)) throw new Error(`Unknown argument: ${name}`);
    const { type, minimum } = schema.properties[name];
    if (type === 'string' ? typeof value !== 'string' : !Number.isSafeInteger(value) || value < minimum) {
      throw new Error(`Invalid argument: ${name}`);
    }
  }
}

async function publishFile(target, source, previous) {
  const temp = join(dirname(target), `.askme-cli-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, source, { flag: 'wx', mode: previous?.mode ?? 0o666 });
    if (previous === undefined) {
      await link(temp, target);
      return;
    }
    if ((await textFile(target)).source !== previous.source) {
      throw new Error('The file changed before the edit could be applied. Read it again.');
    }
    await rename(temp, target);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

async function runShell(command, root, keyName, key, signal) {
  const windows = process.platform === 'win32';
  const executable = windows
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/bin/sh';
  const args = windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); ${command}`]
    : ['-c', command];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name, value]) =>
    name.toLowerCase() !== keyName?.toLowerCase() && !(key && value.includes(key))));
  try {
    const { stdout, stderr } = await exec(executable, args, {
      cwd: root, env, signal, windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024,
    });
    return { exit_code: 0, stdout, stderr };
  } catch (error) {
    const { code, stdout = '', stderr = '' } = error;
    return {
      exit_code: typeof code === 'number' ? code : null,
      error: error.killed ? 'Command exceeded the runtime or output limit.' : error.signal ?? code,
      stdout, stderr,
    };
  }
}

export async function workspace(directory, { approve, readOnly, key, keyName }) {
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new Error('Workspace must be a directory.');
  const definitions = readOnly ? toolDefinitions.slice(0, 3) : toolDefinitions;

  const handlers = {
    async list_files({ path = '.' }) {
      const files = [];
      const limited = await visitFiles(await safePath(root, path), (file) => {
        files.push(displayPath(root, file));
        return files.length === 200;
      });
      return { files, limited };
    },
    async search_files({ query, path = '.' }) {
      if (!query.trim() || query.length > 300 || /[\r\n]/.test(query)) {
        throw new Error('Search requires one nonempty line of up to 300 characters.');
      }
      const search = query.toLowerCase();
      const matches = [];
      const limited = await visitFiles(await safePath(root, path), async (file) => {
        const contents = await textFile(file).catch(() => null);
        if (!contents) return false;
        const lines = contents.source.split(/\r?\n/);
        for (const [index, content] of lines.entries()) {
          const match = content.toLowerCase().indexOf(search);
          if (match === -1) continue;
          const start = Math.max(0, match - 80);
          matches.push({ path: displayPath(root, file), line: index + 1, text: content.slice(start, start + 220) });
          if (matches.length === 50) return true;
        }
        return false;
      });
      return { matches, limited };
    },
    async read_file({ path, start_line = 1, end_line = start_line + 199 }) {
      if (end_line < start_line) throw new Error('end_line must be greater than or equal to start_line.');
      const file = await safePath(root, path);
      const { source } = await textFile(file);
      const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      const end = Math.min(end_line, start_line + 199, lines.length);
      return {
        path: displayPath(root, file),
        total_lines: lines.length,
        content: lines.slice(start_line - 1, end)
          .map((content, index) => `${start_line + index}: ${shorten(content, 1000)}`).join('\n'),
      };
    },
    async edit_file({ path, old_text, new_text }) {
      if (!old_text || old_text === new_text) throw new Error('Provide distinct old and new text.');
      const target = await safePath(root, path);
      const previous = await textFile(target);
      const bom = previous.source.startsWith('\uFEFF') ? '\uFEFF' : '';
      const original = previous.source.slice(bom.length);
      const normalize = (value) => value.replace(/\r\n/g, '\n');
      const useCrlf = original.includes('\r\n') && !/(?<!\r)\n/.test(original);
      const oldText = useCrlf ? normalize(old_text).replace(/\n/g, '\r\n') : old_text;
      const newText = useCrlf ? normalize(new_text).replace(/\n/g, '\r\n') : new_text;
      const index = original.indexOf(oldText);
      if (index === -1 || original.indexOf(oldText, index + 1) !== -1) {
        throw new Error('old_text must match exactly once. Read the file again or include more context.');
      }
      const source = bom + original.slice(0, index) + newText + original.slice(index + oldText.length);
      if (Buffer.byteLength(source) > maxFileSize) throw new Error('The edited file exceeds 1 MiB.');
      if (source === previous.source) throw new Error('The edit would leave the file unchanged.');
      const lines = (prefix, value) => normalize(value).split('\n').map((line) => prefix + line).join('\n');
      const preview = `--- ${path}\n+++ ${path}\n${lines('- ', oldText)}\n${lines('+ ', newText)}`;
      if (!await approve('Edit file', preview)) return { denied: true };
      await safePath(root, path);
      await publishFile(target, source, previous);
      return { edited: path };
    },
    async create_file({ path, content }) {
      if (Buffer.byteLength(content) > maxFileSize) throw new Error('The new file exceeds 1 MiB.');
      const target = await safePath(root, path, true);
      if (target === root) throw new Error('Provide a file name.');
      if (!await approve('Create file', `${path}\n\n${content}`)) return { denied: true };
      await safePath(root, path, true);
      await publishFile(target, content);
      return { created: path };
    },
    async run_command({ command }, signal) {
      if (!command.trim() || command.length > 8000 || command.includes('\0')) {
        throw new Error('Provide a nonempty command up to 8,000 characters.');
      }
      if (!await approve('Run command', `Workspace: ${root}\n\n${command}`)) return { denied: true };
      signal?.throwIfAborted();
      const result = await runShell(command, root, keyName, key, signal);
      result.stdout = shorten(redact(result.stdout, key), 4000);
      result.stderr = shorten(redact(result.stderr, key), 4000);
      return result;
    },
  };

  return {
    root, definitions,
    async call(name, rawArgs, signal) {
      const definition = definitions.find((definition) => definition.function.name === name);
      let result;
      try {
        if (!definition) throw new Error('Tool is unavailable in this session.');
        if (rawArgs.length > 4 * maxFileSize) throw new Error('Tool arguments are too large.');
        const args = JSON.parse(rawArgs);
        validateArgs(args, definition.function.parameters);
        signal?.throwIfAborted();
        result = await handlers[name](args, signal);
      } catch (error) {
        result = { error: error instanceof SyntaxError ? 'Invalid arguments JSON.' : error.message };
      }
      const content = JSON.stringify(result, (_name, value) => typeof value === 'string' ? redact(value, key) : value);
      return content.length > maxReplySize
        ? JSON.stringify({ partial_result: shorten(content, maxReplySize - 100) })
        : content;
    },
  };
}
