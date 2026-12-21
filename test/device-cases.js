'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const { Readable } = require('node:stream');
const { once } = require('node:events');
const { endpoint, remember } = require('../src/recent');
const { monkeyArgs, outcome, startRun } = require('../src/monkey');
const { scrcpyArgs, gesture } = require('../src/remote');
const { serverFile, diagnostics, serverArgs, packets, mirrorStream } = require('../src/scrcpy');
const jar = path.join(__dirname, '../assets', serverFile);

test('Only authorized TCP endpoints are remembered, including bracketed IPv6', () => {
  const list = [];
  for (const serial of ['USB', 'host:0', 'host:99999', 'abc._adb-tls-connect._tcp', 'host:5;rm'])
    assert.equal(endpoint(serial), '');
  const serial = '[2001:db8::1]:37102';
  for (const state of ['unauthorized', 'offline']) assert.equal(remember(list, { serial, state }), list);
  assert.equal(remember(list, { serial, state: 'device' })[0].address, serial);
});
test('Reconnect history is bounded, deduplicated and most recent first', () => {
  let list = [];
  const add = serial => (list = remember(list, { serial, state: 'device', model: 'Box' }));
  for (let i = 0; i < 10; i++) add('box' + i + ':5555');
  add('BOX4:5555');
  assert.equal(list.length, 8);
  assert.equal(list[0].address, 'BOX4:5555');
  assert.equal(list[1].address, 'box9:5555');
  assert.ok(!list.some(r => r.address === 'box4:5555' || r.address === 'box0:5555'));
});
test('Monkey launches a single event and chooses the Android TV category explicitly', () => {
  for (const mode of ['tv', 'launch'])
    assert.deepEqual(monkeyArgs('app.demo', mode), [
      'monkey',
      '-p',
      'app.demo',
      '-c',
      'android.intent.category.' + (mode === 'tv' ? 'LEANBACK_LAUNCHER' : 'LAUNCHER'),
      '1'
    ]);
  assert.throws(() => monkeyArgs('app;exit', 'tv'));
});
test('Monkey fixes package and seed and rejects invalid event limits', () => {
  const data = { count: 120, throttle: 250, seed: 42 };
  assert.deepEqual(monkeyArgs('p', 'test', data), ['monkey', '-p', 'p', '-s', '42', '--throttle', '250', '-v', '120']);
  for (const bad of [
    { seed: 0 },
    { seed: 2 ** 31 },
    { count: 0 },
    { count: 10001 },
    { count: 3.4 },
    { throttle: -1 },
    { throttle: 5001 }
  ])
    assert.throws(() => monkeyArgs('p', 'test', { ...data, ...bad }));
});
test('Monkey reports crash, ANR, missing activities and short runs even with a zero exit status', () => {
  for (const text of [
    '// CRASH: p',
    '// NOT RESPONDING: p',
    'ANR in p',
    '** No activities found',
    '** Monkey aborted',
    'SecurityException'
  ])
    assert.ok(outcome({ text: text + '\nEvents injected: 7', code: 0 }, 7).issues.length);
  assert.ok(outcome({ text: 'Events injected: 4', code: 0 }, 7).issues.length);
  assert.deepEqual(outcome({ text: 'Events injected: 7\n// Monkey finished', code: 0 }, 7), { events: 7, issues: [] });
});
test('Monkey cancellation checks a private marker on the recorded PID, never kills by name', async () => {
  const calls = [];
  const client = {
    rawShell(serial, cmd, opts) {
      calls.push(cmd);
      assert.equal(serial, 'mock');
      if (calls.length > 1) return Promise.resolve({ code: 0 });
      opts.onChunk('STUDIO_PID=15', 'stdout');
      opts.onChunk('2\n', 'stdout');
      return new Promise(resolve => opts.signal.addEventListener('abort', () => resolve({ code: null })));
    }
  };
  const run = startRun(client, 'mock', ['monkey', '-p', 'p', '10'], {});
  assert.equal(await run.stop(), true);
  await run.task;
  assert.equal(await run.stop(), true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].includes(calls[0].match(/ADB_STUDIO_MONKEY=\w+/)[0]));
  assert.match(calls[1], /\/proc\/152\/environ .*&& kill -TERM 152$/);
});
test('New devices are silent even with old settings, both players agree on codec selection', () => {
  const options = { audio: true, size: 1920, fps: 60, mbps: 8 };
  assert.ok(scrcpyArgs('mock', options).includes('--no-audio'));
  for (const [mode, flags] of [
    ['off', ['--no-audio']],
    ['raw', ['--audio-codec=raw']],
    ['aac', ['--audio-codec=aac']],
    ['aac-google', ['--audio-codec=aac', '--audio-encoder=OMX.google.aac.encoder']],
    ['opus', ['--audio-codec=opus']]
  ]) {
    const args = scrcpyArgs('mock', { ...options, audioMode: mode });
    assert.deepEqual(
      args.filter(a => a.includes('audio')),
      flags
    );
    const server = serverArgs('file', '00000010', 'h264', mode);
    assert.ok(server.includes('audio=' + (mode !== 'off')));
    for (const flag of flags.filter(f => f !== '--no-audio'))
      assert.ok(server.includes(flag.slice(2).replace('-', '_')));
  }
  assert.throws(() => serverArgs('file', 'a', 'hevc', 'off'));
  assert.throws(() => scrcpyArgs('mock', { ...options, audioMode: 'bogus' }));
  assert.match(
    diagnostics('AudioEncoder ERROR here\n' + ' at java.foo\n'.repeat(100) + 'Killed'),
    /^AudioEncoder ERROR/
  );
});
function session(w, h) {
  const b = Buffer.alloc(12);
  b[0] = 0x80;
  b.writeUInt32BE(w, 4);
  b.writeUInt32BE(h, 8);
  return b;
}
function frame(flags, bytes, pts = 0) {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(pts));
  b[0] |= flags;
  b.writeUInt32BE(bytes.length, 8);
  return Buffer.concat([b, Buffer.from(bytes)]);
}
test('scrcpy 5.1 parser handles fragmented Annex B, key frame timestamps and rotation', async () => {
  const data = Buffer.concat([
    Buffer.from('h264'),
    session(1920, 1080),
    frame(64, [7, 8]),
    frame(32, [1, 2], 12345678901),
    session(1080, 1920)
  ]);
  const stream = Readable.from(Array.from(data, b => Buffer.from([b])));
  const it = packets(stream, 'h264');
  assert.equal((await it.next()).value.width, 1920);
  assert.equal((await it.next()).value.config, true);
  const p = (await it.next()).value;
  assert.equal(p.key, true);
  assert.equal(p.pts, 12345678901);
  assert.deepEqual([...new Uint8Array(p.bytes)], [1, 2]);
  assert.equal((await it.next()).value.width, 1080);
  await assert.rejects(it.next(), /закрыт/);
});
test('scrcpy rejects disabled streams, oversized frames and malformed metadata', async () => {
  const b = Buffer.alloc(12);
  b.writeUInt32BE(0x70000000, 8);
  for (const bytes of [
    Buffer.alloc(4),
    Buffer.from('opus'),
    Buffer.concat([Buffer.from('h264'), b]),
    Buffer.concat([Buffer.from('h264'), session(0, 20)])
  ])
    await assert.rejects(packets(Readable.from([bytes]), 'h264').next());
});
for (const mode of ['off', 'raw'])
  test('Embedded player via mock ADB and loopback · ' + mode, { timeout: 8000 }, async t => {
    const ctrl = new AbortController();
    const calls = [],
      sockets = [],
      seen = [];
    const server = net.createServer(s => {
      sockets.push(s);
      s.on('error', () => {});
      if (sockets.length === 1)
        s.write(Buffer.concat([Buffer.from('\0h264'), session(1280, 720), frame(32, [9, 8, 7], 250)]));
      else s.write(Buffer.concat([Buffer.from('\0raw'), frame(0, [0, 1, 2, 3], 180)]));
    });
    t.after(() => {
      ctrl.abort();
      for (const s of sockets) s.destroy();
      server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const mock = {
      async run(args, opts) {
        assert.equal(opts.serial, 'mock');
        calls.push(args);
        return { code: 0, stdout: String(port), text: '' };
      },
      async shell(serial, args, opts) {
        assert.equal(serial, 'mock');
        calls.push(args);
        if (args[0] === 'env') await once(opts.signal, 'abort');
        return { code: 0, text: '' };
      }
    };
    await mirrorStream(mock, 'mock', jar, 'h264', mode, ctrl.signal, async m => {
      seen.push(m.type);
      if (seen.includes('videoData') && (mode === 'off' || seen.includes('audioData'))) ctrl.abort();
      return true;
    });
    assert.equal(sockets.length, mode === 'off' ? 1 : 2);
    assert.ok(seen.includes('session') && seen.includes('videoData'));
    assert.equal(seen.includes('audioData'), mode === 'raw');
    assert.equal(calls[0][0], 'push');
    const remote = calls[0][2];
    const scid = calls
      .find(a => a[0] === 'env')
      .find(a => a.startsWith('scid='))
      .slice(5);
    assert.match(scid, /^[0-7][a-f0-9]{7}$/);
    assert.deepEqual(calls[2], ['forward', 'tcp:0', 'localabstract:scrcpy_' + scid]);
    assert.deepEqual(calls.slice(-2), [
      ['forward', '--remove', 'tcp:' + port],
      ['rm', '-f', remote]
    ]);
  });
test('scrcpy removes only its own temporary server on startup failure', async () => {
  const shell = [];
  const client = {
    run: async args => {
      if (args[0] === 'forward') throw new Error('test failure');
    },
    shell: async (serial, args) => {
      shell.push(args);
      return { code: 0, text: '' };
    }
  };
  await assert.rejects(
    mirrorStream(client, 'mock', jar, 'vp8', 'off', new AbortController().signal, () => true),
    /test failure/
  );
  assert.deepEqual(shell[1], ['rm', '-f', shell[0][2]]);
});
test('Scaled video gestures still map to the native 4K surface', () => {
  assert.deepEqual(gesture({ type: 'tap', x: 0.75, y: 0.5 }, { width: 3840, height: 2160 }), [
    'input',
    'tap',
    '2880',
    '1080'
  ]);
});
