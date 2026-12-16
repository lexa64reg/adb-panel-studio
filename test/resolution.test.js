'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { inflateRawSync } = require('node:zlib');
const { AdbClient } = require('../src/adb');
const { recordToDisk } = require('../src/recorder');
const { ResolutionSession, captureJobs, properties, looksAmlogic, statusOf } = require('../src/resolution');
const { createZip, crc32 } = require('../src/zip');

const response = (stdout = '', code = 0, stderr = '') => ({ stdout, code, stderr, text: (stdout + '\n' + stderr).trim(), truncated: false });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=', 'base64');
class ReadOnlyClient {
  constructor(amlogic = false) { this.calls = []; this.mode = '4k'; this.amlogic = amlogic; this.offline = false; }
  async run(args, options) {
    this.calls.push({ args, serial: options.serial }); assert.equal(options.serial, 'TEST_PANEL');
    if (args[0] === 'get-state') { if (this.offline) throw new Error('device offline'); return response('device\n'); }
    if (args[0] === 'pull') { await fs.writeFile(args[2], png); return response('1 file pulled'); }
    throw new Error('Mutation/unexpected ADB command: ' + args.join(' '));
  }
  async shell(serial, args) {
    assert.equal(serial, 'TEST_PANEL'); this.calls.push({ args, serial });
    assert.ok(!['put', 'reset', 'reboot', 'root', 'setprop', 'disable-user', 'install'].some(v => args.includes(v)), 'Collection attempted a configuration write');
    if (args[0] === 'su') return this.rawShell(serial, args[2]);
    if (args[0] === 'getprop') return response('[ro.product.model]: [Test TV]\n[ro.board.platform]: [' + (this.amlogic ? 'meson' : 'unknown') + ']\n[ro.build.version.release]: [11]\n');
    if (args[0] === 'wm') { assert.equal(args.length, 2); return response(args[1] === 'size' ? 'Physical size: 3840x2160\n' + (this.mode === 'fhd' ? 'Override size: 1920x1080\n' : '') : 'Physical density: 320\n'); }
    if (args[0] === 'dmesg') return response('', 1, 'dmesg: Permission denied');
    if (args[0] === 'dumpsys' && args.includes('display')) return response('DisplayDeviceInfo 3840 x 2160\nactiveMode=1\nsupportedModes=[3840x2160@60,1920x1080@60]\nmodeId=1 refreshRate=60\n');
    if (args[0] === 'dumpsys' && args.includes('SurfaceFlinger')) return response('HWC composition\nlayerStack=0\n');
    if (args[0] === 'cat' && args[1].startsWith('/sys/')) return response('', 1, 'No such file or directory');
    return response('mock readable data\n');
  }
  async rawShell(serial, command) { this.calls.push({ serial, command }); assert.equal(serial, 'TEST_PANEL'); assert.ok(!/>\s*\/sys\//.test(command)); return response('--- /sys/class/drm/card0-eDP-1/modes ---\n3840x2160\n'); }
}
function mockRecorder(client, args, filename, options) {
  assert.equal(options.serial, 'TEST_PANEL'); assert.deepEqual(args.slice(0, 1), ['shell']);
  let resolve;
  const done = new Promise(r => { resolve = r; });
  const started = Promise.all([fs.writeFile(filename, 'display: baseline\nunchanged line\n'), fs.writeFile(filename + '.stderr.txt', '')]);
  const state = { status: 'running', bytes: 42, expectedStop: false };
  return { state, started, done, async stop() { await started; await fs.appendFile(filename, 'panel: mocked PLL lock failed\n'); Object.assign(state, { status: 'stopped', expectedStop: true, endedAt: new Date().toISOString() }); resolve(state); options.onExit?.(state); return state; } };
}
async function temporary(t) {
  const parent = path.resolve(process.env.ADB_PANEL_TEST_TMP || os.tmpdir()); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'adb-resolution-test-'));
  t.after(async () => { assert.equal(path.dirname(directory), parent); assert.ok(path.basename(directory).startsWith('adb-resolution-test-')); await fs.rm(directory, { recursive: true, force: true }); });
  return directory;
}
function unzipSmall(buffer) {
  const result = new Map();
  const end = buffer.length - 22, count = buffer.readUInt16LE(end + 10); let position = buffer.readUInt32LE(end + 16);
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(position), 0x02014b50);
    const length = buffer.readUInt16LE(position + 28), compressed = buffer.readUInt32LE(position + 20), start = buffer.readUInt32LE(position + 42), name = buffer.toString('utf8', position + 46, position + 46 + length);
    const dataStart = start + 30 + buffer.readUInt16LE(start + 26) + buffer.readUInt16LE(start + 28);
    const raw = inflateRawSync(buffer.subarray(dataStart, dataStart + compressed));
    assert.equal((crc32(raw) ^ 0xffffffff) >>> 0, buffer.readUInt32LE(position + 16));
    result.set(name, raw); position += 46 + length + buffer.readUInt16LE(position + 30) + buffer.readUInt16LE(position + 32);
  }
  return result;
}

test('Properties identify Amlogic only from retrieved platform evidence', () => {
  assert.equal(looksAmlogic(properties('[ro.hardware]: [amlogic]\n')), true);
  assert.equal(looksAmlogic(properties('[ro.hardware]: [mtk]\n')), false);
});
test('Missing interfaces and denied access remain availability facts', () => {
  for (const text of ['Permission denied', 'No such file or directory', 'Интерфейс отсутствует или недоступен']) assert.equal(statusOf(response(text, 1)), 'unavailable');
  assert.equal(statusOf(response('Error: capture failed')), 'failed');
});
test('Diagnostic jobs contain no commands that configure display, mount or obtain root', () => {
  for (const job of captureJobs(true)) {
    if (job.args?.[0] === 'wm') assert.equal(job.args.length, 2);
    assert.ok(!/\b(?:setprop|stayon|mount|reboot|modetest|devmem)\b|>\s*\/sys/.test(job.raw || job.args.join(' ')), job.name);
  }
});
test('Complete manual 4K→FHD session preserves originals and renders qualified comparison', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient();
  const session = await ResolutionSession.create(client, directory, 'TEST_PANEL', { switchMethod: 'Settings/OEM menu' }, { recorder: mockRecorder });
  await session.startStreams(); const a = await session.capture('4k');
  await session.mark('operator-marker', 'Switch to FHD'); client.mode = 'fhd'; const b = await session.capture('fhd');
  await session.observe(b.id, { physical: 'pattern', screenshot: 'normal' }); await session.stop();
  const report = await fs.readFile(await session.report(), 'utf8');
  assert.equal(a.screenshot.status, 'ok'); assert.equal(b.screenshot.status, 'ok'); assert.equal(a.logicalDisplay.overrideSize, null); assert.equal(b.logicalDisplay.overrideSize, '1920x1080');
  assert.match(report, /нельзя подтвердить исправность HWC/); assert.match(report, /unavailable/); assert.match(report, /Settings\/OEM menu/);
  const raw = await fs.readFile(session.file('streams/resolution_switch.log'), 'utf8');
  assert.match(raw, /unchanged line/); assert.match(raw, /PLL lock failed/);
  const filtered = await fs.readFile(session.file('reports/resolution_switch-filtered.txt'), 'utf8'); assert.ok(!filtered.includes('unchanged line')); assert.match(filtered, /PLL lock failed/);
  assert.ok(client.calls.every(c => c.serial === 'TEST_PANEL')); assert.ok(!client.calls.some(c => c.args?.[0] === 'su'));
  const target = directory + '.zip'; t.after(() => fs.unlink(target).catch(() => {})); await session.archive(target);
  const entries = unzipSmall(await fs.readFile(target)); assert.ok(entries.has('session.json')); assert.ok(entries.has('REPORT_RU.md')); assert.ok(entries.has('stages/' + a.id + '/screen.png'));
});
test('Screenshot is captured before lengthy dumps and only its owned temporary PNG is removed', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(), session = await ResolutionSession.create(client, directory, 'TEST_PANEL');
  await session.capture('4k');
  const screen = client.calls.findIndex(c => c.args?.[0] === 'screencap'), dumps = client.calls.findIndex(c => c.args?.[0] === 'dumpsys');
  assert.ok(screen < dumps); const removal = client.calls.find(c => c.args?.[0] === 'rm'); assert.match(removal.args[2], /^\/data\/local\/tmp\/adb-resolution-[a-f0-9]+\.png$/);
});
test('Amlogic-specific reads are conditional and existing su is opt-in', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(true), session = await ResolutionSession.create(client, directory, 'TEST_PANEL', {}, { useSu: true });
  const stage = await session.capture('4k'); assert.equal(stage.amlogicDetected, true); assert.ok(stage.results.some(r => r.name === 'amlogic-lcd-info')); assert.ok(client.calls.some(c => c.args?.[0] === 'su'));
  assert.ok(!client.calls.some(c => c.args?.[0] === 'root'));
});
test('Capture cancellation preserves partial files and blocks overlapping snapshots', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(), session = await ResolutionSession.create(client, directory, 'TEST_PANEL');
  const controller = new AbortController(); controller.abort();
  const first = session.capture('4k', { signal: controller.signal });
  await assert.rejects(session.capture('fhd'), /занята/); await assert.rejects(first, /частично/);
  const saved = JSON.parse(await fs.readFile(session.file('session.json'), 'utf8')); assert.equal(saved.stages[0].status, 'cancelled');
});
test('Offline capture fails early instead of querying another connected panel', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(); client.offline = true;
  const session = await ResolutionSession.create(client, directory, 'TEST_PANEL'); await assert.rejects(session.capture('4k'), /offline/);
  assert.equal(client.calls.length, 1); assert.equal(session.model.stages[0].status, 'failed');
});
test('Opening an existing session issues no ADB commands and refuses further recording', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(), session = await ResolutionSession.create(client, directory, 'TEST_PANEL');
  await session.capture('4k'); await session.stop(); const count = client.calls.length;
  const opened = await ResolutionSession.open(client, session.directory); await opened.report(); assert.equal(client.calls.length, count);
  await assert.rejects(opened.capture('fhd'), /просмотра/); await assert.rejects(opened.startStreams(), /просмотра/);
});
test('Incomplete report labels missing phases and black screenshots do not prove composition faults', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(), session = await ResolutionSession.create(client, directory, 'TEST_PANEL');
  const stage = await session.capture('4k'); await session.observe(stage.id, { physical: 'black', screenshot: 'black' }); await session.stop();
  const report = await fs.readFile(await session.report(), 'utf8'); assert.match(report, /Сравнение неполное/); assert.match(report, /secure\/DRM/); assert.match(report, /сам по себе не подтверждает/);
});
test('Photos are copied as immutable evidence and traversal paths are refused', async t => {
  const directory = await temporary(t), client = new ReadOnlyClient(), session = await ResolutionSession.create(client, directory, 'TEST_PANEL');
  const stage = await session.capture('4k'), photo = path.join(directory, 'original.png'); await fs.writeFile(photo, png);
  const attached = await session.addPhoto(stage.id, photo); assert.deepEqual(await fs.readFile(session.file(attached)), png); assert.deepEqual(await fs.readFile(photo), png);
  assert.throws(() => session.file('../secret'), /вне/);
});
test('Native stream recorder writes beyond in-memory command limits without truncation', { timeout: 8000 }, async t => {
  const directory = await temporary(t), target = path.join(directory, 'stream.log');
  const client = new AdbClient({ executable: process.execPath, spawn(exe, _args, options) { return spawn(exe, ['-e', "process.stdout.write('a'.repeat(300000)+'TAIL\\n');setInterval(()=>{},1000)"], options); } });
  const handle = recordToDisk(client, ['logcat'], target, { serial: 'TEST_PANEL' }); await handle.started;
  for (let i = 0; handle.state.bytes < 300005 && i < 250; i++) await new Promise(r => setTimeout(r, 10));
  const result = await handle.stop(); assert.equal(result.status, 'stopped'); assert.equal((await fs.readFile(target)).length, 300005); assert.ok((await fs.readFile(target, 'utf8')).endsWith('TAIL\n')); assert.equal(client.children.size, 0);
});
test('Native stream startup failure is retained, not converted into a successful log', async t => {
  const directory = await temporary(t), client = new AdbClient({ executable: path.join(directory, 'missing-adb.exe') });
  const handle = recordToDisk(client, ['logcat'], path.join(directory, 'failed.log'), { serial: 'TEST_PANEL' });
  await assert.rejects(handle.started); const result = await handle.done; assert.equal(result.status, 'error'); assert.ok(result.error);
});
test('ZIP32 writer preserves binary and Unicode, refuses overwrite and recursive inclusion', async t => {
  assert.equal((crc32(Buffer.from('123456789')) ^ 0xffffffff) >>> 0, 0xcbf43926);
  const directory = await temporary(t), root = path.join(directory, 'session'); await fs.mkdir(root); await fs.writeFile(path.join(root, 'матрица.png'), png); await fs.writeFile(path.join(root, 'empty.txt'), '');
  const destination = path.join(directory, 'report.zip'); await createZip(root, destination); const entries = unzipSmall(await fs.readFile(destination));
  assert.deepEqual(entries.get('матрица.png'), png); assert.equal(entries.get('empty.txt').length, 0);
  await assert.rejects(createZip(root, destination), /EEXIST/); await assert.rejects(createZip(root, path.join(root, 'recursive.zip')), /вне/);
});
