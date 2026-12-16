'use strict';
const fs = require('node:fs');
const { finished } = require('node:stream/promises');
const { renderCommand } = require('./adb');

// Pipe complete streams to disk with backpressure; the Output panel is not the archive.
function recordToDisk(client, args, filename, options = {}) {
  const fullArgs = ['-s', options.serial, ...args];
  client.onCommand(renderCommand(client.executable, fullArgs));
  const state = { status: 'starting', startedAt: new Date().toISOString(), bytes: 0, stderrBytes: 0, expectedStop: false };
  let child, stopping = false, output, errors, settled = false, resolveDone, resolveStarted, rejectStarted, startedSettled = false;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const started = new Promise((resolve, reject) => { resolveStarted = resolve; rejectStarted = reject; });
  // Failures are retained as session evidence, including early daemon/permission failures.
  const complete = async (code, error) => {
    if (settled) return;
    settled = true;
    if (child) client.children.delete(child);
    if (!startedSettled) { startedSettled = true; rejectStarted(error || new Error('Поток не запустился.')); }
    output?.end(); errors?.end();
    const writes = await Promise.allSettled([output ? finished(output) : Promise.resolve(), errors ? finished(errors) : Promise.resolve()]);
    const writeError = writes.find(r => r.status === 'rejected')?.reason;
    Object.assign(state, { status: error || writeError ? 'error' : stopping ? 'stopped' : 'exited', exitCode: code, endedAt: new Date().toISOString(), error: error?.message || writeError?.message || null, expectedStop: stopping });
    resolveDone({ ...state }); options.onExit?.({ ...state });
  };
  try {
    output = fs.createWriteStream(filename, { flags: 'wx' });
    errors = fs.createWriteStream(filename + '.stderr.txt', { flags: 'wx' });
    const writeFailure = error => { child?.kill(); void complete(null, error); };
    output.on('error', writeFailure); errors.on('error', writeFailure);
    child = client.spawn(client.executable, fullArgs, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    client.children.add(child);
    child.stdout.on('data', chunk => { state.bytes += chunk.length; });
    child.stderr.on('data', chunk => { state.stderrBytes += chunk.length; });
    child.stdout.pipe(output, { end: false }); child.stderr.pipe(errors, { end: false });
    child.once('spawn', () => { state.status = 'running'; if (!startedSettled) { startedSettled = true; resolveStarted(); } });
    child.once('error', error => { void complete(null, error); });
    child.once('close', code => { void complete(code); });
  } catch (error) { void complete(null, error); }
  return {
    state, started, done,
    async stop() { stopping = true; state.expectedStop = true; if (!settled) child?.kill(); return done; }
  };
}
module.exports = { recordToDisk };
