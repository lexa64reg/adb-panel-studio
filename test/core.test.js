'use strict';
const test = require('node:test');
require('./device-cases');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { AdbClient, CancelledError, quoteShell, renderCommand, parseEndpoint, assertShellSuccess } = require('../src/adb');
const { parseDevices, parsePackages, parseActivities, parseDisplay, validateSize, validateDensity, remotePath, parseDirectory, toCsv } = require('../src/parsers');
const { PanelService } = require('../src/panel');
const { SnapshotStore } = require('../src/store');
const { entries, validateCustomFile, interpolateArgs } = require('../src/catalog');
const manifest = require('../package.json');
require('./catalog-cases');
require('./studio-cases');

const ok = stdout => ({ code: 0, stdout, stderr: '', text: stdout.trim(), truncated: false });
class FakeClient {
  constructor() { this.size = null; this.density = null; this.user = 0; this.calls = []; this.failDensityOnce = false; this.ignoreSizeOnce = false; this.failRestore = false; }
  async shell(serial, args) {
    this.calls.push({ serial, args });
    const [command, kind, value] = args;
    if (command === 'am' && kind === 'get-current-user') return ok(String(this.user));
    if (command === 'wm') {
      if (value === undefined) return ok(kind === 'size' ? 'Physical size: 3840x2160\n' + (this.size ? 'Override size: ' + this.size + '\n' : '') : 'Physical density: 320\n' + (this.density ? 'Override density: ' + this.density + '\n' : ''));
      if (kind === 'density' && this.failDensityOnce) { this.failDensityOnce = false; return ok('Error: mocked density permission failure'); }
      if (kind === 'size' && this.ignoreSizeOnce) { this.ignoreSizeOnce = false; return ok(''); }
      if (value === 'reset' && this.failRestore) return { ...ok('Permission Denial: mocked restore failure'), code: 1 };
      if (kind === 'size') this.size = value === 'reset' ? null : value;
      else this.density = value === 'reset' ? null : +value;
      return ok('');
    }
    if (command === 'pm' && args[1] === 'list') {
      const names = args.includes('-s') ? ['com.android.settings'] : args.includes('-d') ? ['com.example.disabled'] : ['com.android.settings', 'com.example.player', 'com.example.disabled'];
      return ok(names.map(p => 'package:' + (args.includes('-f') ? '/data/app/~~Ab==/' + p + '-X==/base.apk=' : '') + p).join('\n'));
    }
    if (command === 'cmd' && args.includes('query-activities')) return ok(args.includes('android.intent.category.LEANBACK_LAUNCHER') ? 'com.example.player/.TvActivity\n' : 'com.example.player/.MainActivity\n');
    if (command === 'am' && kind === 'start') return ok('Starting: mock\nStatus: ok');
    throw new Error('Unhandled fake command: ' + args.join(' '));
  }
  async rawShell(serial, command) { this.calls.push({ serial, command }); return ok('d\0/sdcard/Movies\0f\0/sdcard/a b\'$.txt\0'); }
}
class MemoryStore {
  constructor() { this.snapshots = []; this.pendingRecords = new Map(); }
  async save(snapshot) { this.snapshots.push(snapshot); return 'snapshot-' + this.snapshots.length; }
  async setPending(record) { this.pendingRecords.set(record.snapshot.serial, record); }
  async clearPending(snapshotPath) { for (const [serial, r] of this.pendingRecords) if (r.snapshotPath === snapshotPath) this.pendingRecords.delete(serial); }
}
function fixture() { const client = new FakeClient(); const store = new MemoryStore(); return { client, store, service: new PanelService(client, store) }; }

test('Device parser retains transport state, model, USB and TLS network devices', () => {
  const devices = parseDevices('List of devices attached\r\nUSB1 device product:x model:Big_Panel transport_id:1\r\n192.168.1.50:5555 offline\nadb-abc._adb-tls-connect._tcp device model:TV\nUSB2 unauthorized\n');
  assert.equal(devices.length, 4); assert.equal(devices[0].model, 'Big Panel'); assert.equal(devices[0].network, false);
  assert.equal(devices[1].state, 'offline'); assert.equal(devices[2].network, true); assert.equal(devices[3].state, 'unauthorized');
});
test('Empty devices list is a valid disconnected state', () => assert.deepEqual(parseDevices('List of devices attached\n\n'), []));
test('Package parser preserves base64 equals signs and paths, IDs and metadata', () => {
  const result = parsePackages('package:/data/app/~~Ab==/com.example.player-X==/base.apk=com.example.player versionCode:42 uid:10012\npackage:android\n');
  assert.equal(result[0].apkPath, '/data/app/~~Ab==/com.example.player-X==/base.apk'); assert.equal(result[0].package, 'com.example.player');
  assert.equal(result[0].versionCode, '42'); assert.equal(result[1].package, 'android');
});
test('Activity parser excludes diagnostics, supports inner classes and deduplicates', () => {
  assert.deepEqual(parseActivities('1 activities found:\ncom.example/.Main$Inner\ncom.other/.Other\ncom.example/.Main$Inner', 'com.example'), ['com.example/.Main$Inner']);
});
test('Display parser handles absent overrides and CRLF', () => {
  assert.deepEqual(parseDisplay('Physical size: 3840x2160\r\n', 'Physical density: 320\r\n'), { physicalSize: '3840x2160', physicalDensity: 320, overrideSize: null, overrideDensity: null });
});
test('Display parser reads both overrides and rejects unknown OEM output', () => {
  assert.equal(parseDisplay('Physical size: 3840x2160\nOverride size: 1920x1080', 'Physical density: 320\nOverride density: 160').overrideDensity, 160);
  assert.throws(() => parseDisplay('permission denied', ''), /разобрать/);
});
test('Display parameter validation rejects injection and invalid numbers', () => {
  assert.equal(validateSize('3840x2160'), '3840x2160'); assert.equal(validateDensity('240'), 240);
  for (const bad of ['1920x1080; reboot', '0x1', '-1x100', '999999x999']) assert.throws(() => validateSize(bad));
  for (const bad of [0, 71, 2001, NaN, 160.5, '160;reboot']) assert.throws(() => validateDensity(bad));
});
test('Network endpoints validate IPv4, DNS, IPv6 and reject shell-like inputs', () => {
  assert.equal(parseEndpoint('192.168.1.5', 5555), '192.168.1.5:5555'); assert.equal(parseEndpoint('[fe80::1]:37123'), '[fe80::1]:37123');
  for (const bad of ['-s other:5', 'ip:0', 'ip:65536', 'x;reboot:5555', 'ip:123\nreboot', 'ip']) assert.throws(() => parseEndpoint(bad));
});
test('Android shell quoting handles apostrophes, spaces and literal dollar signs', () => {
  assert.equal(quoteShell("x'y$z"), "'x'\"'\"'y$z'"); assert.equal(quoteShell(''), "''");
  assert.ok(renderCommand('C:\\ADB path\\adb.exe', ['shell', 'x$y'], 'win32').includes("'x$y'"));
});
test('Zero-exit Android Error/Failure output is treated as a failed mutation', () => {
  for (const text of ['Error: bad', 'Failure [DELETE_FAILED]', 'Permission Denial: forbidden']) assert.throws(() => assertShellSuccess(ok(text)));
  assert.equal(assertShellSuccess(ok('Success')).code, 0);
});
test('Remote path normalization keeps absolute paths and rejects controls', () => {
  assert.equal(remotePath('/sdcard/Movies/../Download'), '/sdcard/Download');
  for (const p of ['relative', '/sdcard/x\ny', '/sdcard/x\0y']) assert.throws(() => remotePath(p));
});
test('NUL-delimited directory parser preserves spaces and special characters', () => {
  const results = parseDirectory('f\0/sdcard/a b\'$.txt\0d\0/sdcard/Movies\0');
  assert.equal(results[0].directory, true); assert.equal(results[1].name, "a b'$.txt");
});
test('CSV escapes embedded commas, quotes and Unicode with an Excel UTF-8 BOM', () => {
  const csv = toCsv([{ a: 'Русский, "текст"' }], ['a']);
  assert.ok(csv.startsWith('\ufeff')); assert.ok(csv.includes('"Русский, ""текст"""'));
});
test('Native process receives shell arguments as data without host shell expansion', async () => {
  let observedOptions;
  const client = new AdbClient({ executable: process.execPath, spawn(exe, args, options) {
    observedOptions = options;
    return spawn(exe, ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...args], options);
  } });
  const result = await client.shell('USB1', ['echo', "hello' $HOME; & whoami"]);
  const args = JSON.parse(result.stdout);
  assert.deepEqual(args.slice(0, 3), ['-s', 'USB1', 'shell']); assert.equal(args[3], "'echo' 'hello'\"'\"' $HOME; & whoami'");
  assert.equal(observedOptions.shell, false); assert.equal(observedOptions.windowsHide, true);
});
test('Pairing code uses stdin and is absent from the logged command', async () => {
  const logs = []; let receivedArgs;
  const client = new AdbClient({ executable: process.execPath, onCommand: s => logs.push(s), spawn(exe, args, options) {
    receivedArgs = args;
    return spawn(exe, ['-e', "let s='';process.stdin.on('data',x=>s+=x);process.stdin.on('end',()=>console.log(s.trim()==='123456'?'Successfully paired':'Failure'))"], options);
  } });
  const result = await client.run(['pair', '192.168.1.5:37123'], { input: '123456' });
  assert.match(result.text, /Successfully paired/); assert.ok(!logs.join('').includes('123456')); assert.ok(!receivedArgs.includes('123456'));
});
test('Process execution reports ENOENT clearly', async () => {
  const client = new AdbClient({ executable: path.join(os.tmpdir(), 'nonexistent-adb-' + process.pid + '.exe') });
  await assert.rejects(client.run(['version']), /ADB не найден/);
});
test('Process timeout terminates a stuck ADB client', async () => {
  const client = new AdbClient({ executable: process.execPath });
  await assert.rejects(client.run(['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 60 }), /не ответил/);
  assert.equal(client.children.size, 0);
});
test('Cancellation terminates the child and returns CancelledError', async () => {
  const client = new AdbClient({ executable: process.execPath }); const controller = new AbortController();
  const operation = client.run(['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 0, signal: controller.signal });
  setTimeout(() => controller.abort(), 50); await assert.rejects(operation, CancelledError); assert.equal(client.children.size, 0);
});
test('Pre-cancelled process never starts', async () => {
  const controller = new AbortController(); controller.abort(); let called = false;
  const client = new AdbClient({ spawn() { called = true; } });
  await assert.rejects(client.run(['version'], { signal: controller.signal }), CancelledError); assert.equal(called, false);
});
test('Capture limit preserves the tail and marks truncation', async () => {
  const client = new AdbClient({ executable: process.execPath });
  const result = await client.run(['-e', "process.stdout.write('a'.repeat(1000)+'TAIL')"], { captureLimit: 64 });
  assert.equal(result.truncated, true); assert.equal(result.stdout.length, 64); assert.ok(result.stdout.endsWith('TAIL'));
});
test('Shell action refuses an unspecified device', async () => {
  const client = new AdbClient(); await assert.rejects(client.shell('', ['wm', 'size']), /выберите/);
});
test('Display info is read-only', async () => {
  const { client, service } = fixture(); const snapshot = await service.displayState('USB1');
  assert.equal(snapshot.physicalSize, '3840x2160'); assert.equal(client.calls.filter(c => c.args[0] === 'wm' && c.args.length > 2).length, 0);
});
test('Persistent display apply saves snapshot before mutation and keeps chosen values', async () => {
  const { client, service, store } = fixture(); const result = await service.changeDisplay('USB1', { size: '1920x1080', density: 160 });
  assert.equal(store.snapshots.length, 1); assert.equal(store.snapshots[0].overrideSize, null); assert.equal(result.temporary, false);
  assert.equal(client.size, '1920x1080'); assert.equal(client.density, 160);
});
test('Timed display test restores the absence of overrides', async () => {
  const { client, service, store } = fixture(); let applied;
  await service.changeDisplay('USB1', { size: '1920x1080', density: 160, seconds: 0.02, onApplied: () => { applied = [client.size, client.density]; } });
  assert.deepEqual(applied, ['1920x1080', 160]); assert.equal(client.size, null); assert.equal(client.density, null); assert.equal(store.pendingRecords.size, 0);
});
test('Density-only test preserves both previous overrides', async () => {
  const { client, service } = fixture(); client.size = '2560x1440'; client.density = 240;
  await service.changeDisplay('USB1', { density: 180, seconds: 0.02 }); assert.equal(client.size, '2560x1440'); assert.equal(client.density, 240);
});
test('Partial apply failure rolls back both original values', async () => {
  const { client, service } = fixture(); client.size = '2560x1440'; client.density = 240; client.failDensityOnce = true;
  await assert.rejects(service.changeDisplay('USB1', { size: '1920x1080', density: 160 }), /mocked density/);
  assert.equal(client.size, '2560x1440'); assert.equal(client.density, 240);
});
test('Readback detects silently ignored size and restores density', async () => {
  const { client, service } = fixture(); client.ignoreSizeOnce = true;
  await assert.rejects(service.changeDisplay('USB1', { size: '1920x1080', density: 160 }), /не применил/); assert.equal(client.density, null);
});
test('Cancelled display test restores values despite the cancelled signal', async () => {
  const { client, service, store } = fixture(); const controller = new AbortController();
  await assert.rejects(service.changeDisplay('USB1', { density: 160, seconds: 30, signal: controller.signal, onApplied: () => controller.abort() }), CancelledError);
  assert.equal(client.density, null); assert.equal(store.pendingRecords.size, 0);
});
test('Failed display restore retains a durable pending recovery record', async () => {
  const { client, service, store } = fixture();
  await assert.rejects(service.changeDisplay('USB1', { size: '1920x1080', seconds: 0.02, onApplied: () => { client.failRestore = true; } }), /Снимок сохранён/);
  assert.equal(store.pendingRecords.size, 1); assert.match(store.pendingRecords.get('USB1').error, /restore failure/);
});
test('Wrong transport, user or malformed snapshot cannot mutate a display', async () => {
  const { client, service } = fixture(); const snapshot = await service.displayState('USB1');
  await assert.rejects(service.restore('USB2', snapshot), /другому/); client.user = 10;
  await assert.rejects(service.restore('USB1', snapshot), /пользователь/); client.user = 0;
  const broken = { ...snapshot }; delete broken.overrideDensity;
  await assert.rejects(service.restore('USB1', broken), /отсутствует/);
  assert.equal(client.calls.filter(c => c.args[0] === 'wm' && c.args.length > 2).length, 0);
});
test('Legacy PowerShell toolkit snapshots restore original overrides', async () => {
  const { client, service } = fixture();
  await service.restore('USB1', { SchemaVersion: 1, Serial: 'USB1', UserId: 0, DisplayId: 0, PhysicalSize: '3840x2160', PhysicalDensity: 320, OverrideSize: '2560x1440', OverrideDensity: 240 });
  assert.equal(client.size, '2560x1440'); assert.equal(client.density, 240);
});
test('Concurrent display modifications of one transport are refused', async () => {
  const { service } = fixture(); const controller = new AbortController();
  const first = service.changeDisplay('USB1', { density: 160, seconds: 0.1, signal: controller.signal });
  await assert.rejects(service.changeDisplay('USB1', { density: 240 }), /Уже выполняется/); await first;
});
test('Reset backs up state and removes only size/density overrides', async () => {
  const { client, service, store } = fixture(); client.size = '1920x1080'; client.density = 160;
  await service.changeDisplay('USB1', { reset: true }); assert.equal(client.size, null); assert.equal(client.density, null);
  assert.equal(store.snapshots[0].overrideDensity, 160); assert.ok(!client.calls.some(c => c.args.join(' ') === 'wm reset'));
});
test('App list includes disabled/system packages and pins user and serial', async () => {
  const { service } = fixture(); const apps = await service.apps('USB1', 10);
  assert.equal(apps.length, 3); assert.equal(apps.find(a => a.package === 'com.example.disabled').disabled, true);
  assert.equal(apps.find(a => a.package === 'com.android.settings').system, true); assert.ok(apps.every(a => a.serial === 'USB1' && a.userId === 10));
});
test('App launch resolves normal/TV entries and permits explicit inner Activity class', async () => {
  const { service, client } = fixture(); const activities = await service.activities('USB1', 0, 'com.example.player');
  assert.equal(activities.length, 2); await service.launch('USB1', 0, 'com.example.player', 'com.example.player/.Main$Inner');
  assert.ok(client.calls.at(-1).args.includes('com.example.player/.Main$Inner'));
});
test('Remote directory query quotes path as data and preserves returned names', async () => {
  const { service, client } = fixture(); const result = await service.directory('USB1', "/sdcard/a'$x");
  assert.equal(result.length, 2); assert.ok(client.calls.at(-1).command.includes("base='/sdcard/a'\"'\"'$x'"));
});
test('Catalog IDs, action IDs and all parameter placeholders are consistent', () => {
  assert.ok(entries.length >= 100); assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
  const commands = new Set(manifest.contributes.commands.map(c => c.command));
  for (const entry of entries) {
    if (entry.action) assert.ok(commands.has(entry.action), entry.id);
    const keys = new Set(['user', ...(entry.parameters || []).map(p => p.key)]);
    for (const arg of entry.args) for (const match of arg.matchAll(/\{(\w+)\}/g)) assert.ok(keys.has(match[1]), entry.id + ': ' + match[1]);
  }
});
test('Custom commands reject duplicate IDs, wrong kinds and invalid arguments', () => {
  const base = { id: 'test', title: 'Test', kind: 'shell', args: ['echo', '{text}'], parameters: [{ key: 'text', label: 'Text' }] };
  const parsed = validateCustomFile({ commands: [base] }); assert.equal(parsed[0].id, 'custom:test');
  assert.deepEqual(interpolateArgs(parsed[0], { text: 'literal ; $value' }), ['echo', 'literal ; $value']);
  for (const commands of [[base, base], [{ ...base, kind: 'spawn' }], [{ ...base, args: 'not array' }]]) assert.throws(() => validateCustomFile({ commands }));
  assert.throws(() => interpolateArgs(base, {}), /Не заполнен/);
});
test('Snapshot store writes unique backups and serializes independent pending records', async t => {
  const parent = path.resolve(process.env.ADB_PANEL_TEST_TMP || os.tmpdir()); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'adb-panel-test-'));
  t.after(async () => { assert.equal(path.dirname(directory), parent); assert.ok(path.basename(directory).startsWith('adb-panel-test-')); await fs.rm(directory, { recursive: true, force: true }); });
  const store = new SnapshotStore(directory); const snapshot = { serial: 'USB1', savedAt: new Date().toISOString() };
  const [a, b] = await Promise.all([store.save(snapshot), store.save(snapshot)]); assert.notEqual(a, b); assert.equal((await store.list()).length, 2);
  await Promise.all([store.setPending({ snapshotPath: a, snapshot }), store.setPending({ snapshotPath: b, snapshot: { serial: 'USB2' } })]);
  assert.equal(Object.keys(await store.pending()).length, 2); await store.clearPending(a); assert.deepEqual(Object.keys(await store.pending()), ['USB2']);
});
