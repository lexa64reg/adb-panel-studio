'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

class CancelledError extends Error {
  constructor() { super('Операция отменена.'); this.name = 'CancelledError'; }
}
function quoteShell(value) { return "'" + String(value).replace(/'/g, "'\"'\"'") + "'"; }
function renderCommand(executable, args, platform = process.platform) {
  if (platform === 'win32') return '& ' + [executable, ...args].map(v => "'" + String(v).replace(/'/g, "''") + "'").join(' ');
  return [executable, ...args].map(quoteShell).join(' ');
}
function resolveAdb(configured = 'adb', env = process.env, platform = process.platform) {
  if (configured !== 'adb' && configured.trim()) {
    if (/\.(cmd|bat)$/i.test(configured)) throw new Error('Укажите adb.exe, а не BAT/CMD-обёртку.');
    return configured;
  }
  const executable = platform === 'win32' ? 'adb.exe' : 'adb';
  const candidates = (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean).map(p => path.join(p.replace(/^"|"$/g, ''), executable));
  if (platform === 'win32') candidates.push('C:\\ADB\\adb.exe');
  for (const root of [env.ANDROID_SDK_ROOT, env.ANDROID_HOME]) if (root) candidates.push(path.join(root, 'platform-tools', executable));
  if (platform === 'win32' && env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', executable));
  return candidates.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || executable;
}
function parseEndpoint(input, defaultPort) {
  let value = String(input).trim();
  if (!value) throw new Error('Введите IP или имя устройства и порт.');
  if (!value.includes(':') && defaultPort) value += ':' + defaultPort;
  const match = /^(\[[0-9a-fA-F:.%]+\]|[A-Za-z0-9][A-Za-z0-9_.-]*):(\d{1,5})$/.exec(value);
  if (!match || +match[2] < 1 || +match[2] > 65535) throw new Error('Формат: 192.168.1.50:5555 или [IPv6]:порт.');
  return value;
}
function assertShellSuccess(result) {
  if (result.code !== 0 || /(?:^|\n)\s*(?:Error:|Failure\b|SecurityException|java\.\S*Exception|Permission Denial|Unknown command|.*: not found\b|Status:\s*(?!ok\b)\S+)/i.test(result.text)) {
    throw new Error(result.text || 'Android отклонил команду.');
  }
  return result;
}

class AdbClient {
  constructor(options = {}) {
    this.executable = options.executable || 'adb';
    this.timeoutMs = options.timeoutMs || 30000;
    this.onCommand = options.onCommand || (() => {});
    this.spawn = options.spawn || spawn;
    this.children = new Set();
  }
  run(args, options = {}) {
    if (options.signal?.aborted) return Promise.reject(new CancelledError());
    const fullArgs = options.serial ? ['-s', options.serial, ...args] : [...args];
    if (!options.quiet) this.onCommand(renderCommand(this.executable, fullArgs));
    return new Promise((resolve, reject) => {
      let child, timer, settled = false, cancelled = false, timedOut = false;
      let stdout = '', stderr = '', truncated = false;
      const limit = options.captureLimit ?? 8 * 1024 * 1024;
      const finish = (error, code) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        if (child) this.children.delete(child);
        if (error) return reject(error);
        if (cancelled) return reject(new CancelledError());
        if (timedOut) return reject(new Error('ADB не ответил за отведённое время. Проверьте соединение.'));
        const result = { code, stdout, stderr, text: (stdout + (stderr ? '\n' + stderr : '')).trim(), truncated };
        if (code !== 0 && !options.allowFailure) return reject(new Error(result.text || `ADB завершился с кодом ${code}.`));
        resolve(result);
      };
      const abort = () => { cancelled = true; child?.kill(); };
      try {
        child = this.spawn(this.executable, fullArgs, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        this.children.add(child);
        for (const [stream, name] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']]) {
          stream.setEncoding('utf8');
          stream.on('data', chunk => {
            if (name === 'stdout') { stdout += chunk; if (stdout.length > limit) { stdout = stdout.slice(-limit); truncated = true; } }
            else { stderr += chunk; if (stderr.length > limit) { stderr = stderr.slice(-limit); truncated = true; } }
            options.onChunk?.(chunk, name);
          });
        }
        child.on('error', error => finish(new Error(error.code === 'ENOENT' ? 'ADB не найден. Укажите путь к adb.exe в настройках ADB Device Studio.' : error.message)));
        child.on('close', code => finish(null, code));
        // ADB pairing reads a code from stdin. Never put it in argv or the command log.
        child.stdin.on('error', () => {});
        child.stdin.end(options.input === undefined ? undefined : String(options.input) + '\n');
        options.signal?.addEventListener('abort', abort, { once: true });
        if (options.signal?.aborted) abort();
        const timeout = options.timeoutMs ?? this.timeoutMs;
        if (timeout > 0) timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
      } catch (error) { finish(error); }
    });
  }
  shell(serial, args, options = {}) {
    if (!serial) return Promise.reject(new Error('Сначала выберите Android-устройство.'));
    return this.run(['shell', args.map(quoteShell).join(' ')], { ...options, serial });
  }
  rawShell(serial, command, options = {}) {
    if (!serial) return Promise.reject(new Error('Сначала выберите Android-устройство.'));
    return this.run(['shell', command], { ...options, serial });
  }
  dispose() { for (const child of this.children) child.kill(); this.children.clear(); }
}
module.exports = { AdbClient, CancelledError, quoteShell, renderCommand, resolveAdb, parseEndpoint, assertShellSuccess };
