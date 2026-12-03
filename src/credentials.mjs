import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

function dpapi(operation, scope, bytes) {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$entropy = [Convert]::FromBase64String([Console]::In.ReadLine())',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$protected = [Security.Cryptography.ProtectedData]::${operation}($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($protected))',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');

  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true, timeout: 12000, maxBuffer: 64000,
    }, (error, stdout) => {
      if (error || !stdout.trim()) {
        reject(new Error('Windows could not access the protected API key.'));
      } else {
        resolve(Buffer.from(stdout.trim(), 'base64'));
      }
    });
    // Only the private pipe carries the key. The command line contains the script.
    child.stdin.on('error', () => {});
    child.stdin.end(scope.toString('base64') + '\n' + bytes.toString('base64'));
  });
}

export function windowsCredentials(config) {
  if (process.platform !== 'win32' || config.api_key_env === null) return null;
  const directory = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AskMeCli', 'credentials');
  const scope = createHash('sha256').update(
    `AskMeCli\0${new URL(config.base_url).origin}\0${config.api_key_env.toUpperCase()}`,
  ).digest();
  const file = join(directory, scope.toString('hex') + '.dpapi');

  return {
    async load() {
      let payload;
      try {
        payload = await readFile(file);
      } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw new Error('Could not read the saved API key.');
      }
      const bytes = await dpapi('Unprotect', scope, payload);
      try {
        return bytes.toString('utf8');
      } finally {
        bytes.fill(0);
      }
    },
    async save(key) {
      const bytes = Buffer.from(key, 'utf8');
      let protectedBytes;
      try {
        protectedBytes = await dpapi('Protect', scope, bytes);
      } finally {
        bytes.fill(0);
      }
      await mkdir(directory, { recursive: true });
      const temporary = join(directory, `${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, protectedBytes, { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    },
    async remove() {
      try {
        await unlink(file);
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw new Error('Could not remove the saved API key.');
      }
    },
  };
}
