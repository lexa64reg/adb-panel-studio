'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const net = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { assertShellSuccess } = require('./adb');

const serverFile = 'scrcpy-server-v5.1.jar';
const hash = '7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739';
const audioModes = [
  { id: 'off', label: 'Без звука' },
  { id: 'raw', label: 'RAW · PCM', codec: 'raw' },
  { id: 'aac-google', label: 'AAC · OMX.google.aac.encoder', codec: 'aac', encoder: 'OMX.google.aac.encoder' },
  { id: 'aac', label: 'AAC · системный', codec: 'aac' },
  { id: 'opus', label: 'Opus', codec: 'opus' }
];
function audioMode(id) {
  const mode = audioModes.find(m => m.id === id);
  if (!mode) throw new Error('Неизвестный режим звука scrcpy.');
  return mode;
}
function audioArgs(id, native = false) {
  const { codec, encoder } = audioMode(id);
  if (!codec) return [native ? '--no-audio' : 'audio=false'];
  const options = ['audio_codec=' + codec];
  if (encoder) options.push('audio_encoder=' + encoder);
  return native ? options.map(o => '--' + o.replace('_', '-')) : ['audio=true', ...options];
}
function serverArgs(remote, scid, video, audio) {
  if (!['h264', 'vp8'].includes(video)) throw new Error('Выберите H.264 или VP8.');
  return [
    'env',
    'CLASSPATH=' + remote,
    'app_process',
    '/',
    'com.genymobile.scrcpy.Server',
    '5.1',
    'scid=' + scid,
    'tunnel_forward=true',
    'control=false',
    'power_on=false',
    'cleanup=false',
    'send_device_meta=false',
    'send_dummy_byte=true',
    'send_stream_meta=true',
    'send_frame_meta=true',
    'video_codec=' + video,
    'max_size=1920',
    'max_fps=30',
    'video_bit_rate=8000000',
    ...audioArgs(audio)
  ];
}
function diagnostics(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s => s && !/^at /.test(s));
  const lead = lines.filter(l => /exception|error|failed|cannot|killed|denied/i.test(l));
  return (lead.length ? lead : lines).slice(0, 4).join(' · ').slice(0, 500);
}

// scrcpy 5.1 framing, including new session headers when the screen rotates.
// Read exactly one bounded payload at a time even when TCP splits or coalesces frames.
async function* packets(stream, codec) {
  const it = stream[Symbol.asyncIterator]();
  let block = Buffer.alloc(0);
  async function read(n) {
    const data = Buffer.allocUnsafeSlow(n);
    let at = 0;
    while (at < n) {
      if (!block.length) {
        const part = await it.next();
        if (part.done) throw new Error('Поток ' + codec + ' закрыт.');
        block = part.value;
      }
      const bytes = Math.min(n - at, block.length);
      block.copy(data, at, 0, bytes);
      block = block.subarray(bytes);
      at += bytes;
    }
    return data;
  }
  const header = await read(4);
  if (header.readUInt32BE() < 2) throw new Error('Android не смог запустить поток ' + codec + '.');
  if (header.toString('latin1').replace(/^\0+/, '') !== codec) throw new Error('Неверный кодек scrcpy · ' + codec);
  const video = codec === 'h264' || codec === 'vp8';
  while (true) {
    const h = await read(12);
    if (h[0] & 128) {
      const width = h.readUInt32BE(4),
        height = h.readUInt32BE(8);
      if (!video || !width || !height || width > 4096 || height > 4096)
        throw new Error('Неверный размер видео scrcpy.');
      yield { type: 'session', codec, width, height };
      continue;
    }
    const size = h.readUInt32BE(8);
    if (size > (video ? 16 : 1) * 1024 * 1024) throw new Error('Слишком большой пакет scrcpy.');
    if (!size) continue;
    const bytes = await read(size);
    yield {
      type: video ? 'videoData' : 'audioData',
      codec,
      config: !!(h[0] & 64),
      key: !!(h[0] & 32),
      pts: Number(h.readBigUInt64BE() & ((1n << 61n) - 1n)),
      bytes: bytes.buffer
    };
  }
}

// ADB may accept TCP connections before the Android server starts listening.
// Read only the dummy byte. The remaining bytes belong to the video stream.
async function openVideo(port, signal) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const socket = net.createConnection({ host: '127.0.0.1', port, signal });
    const ready = await new Promise(resolve => {
      const timer = setTimeout(() => socket.destroy(), 1500);
      socket.once('error', () => socket.destroy());
      socket.once('close', () => {
        clearTimeout(timer);
        resolve(false);
      });
      socket.once('readable', () => {
        const dummy = socket.read(1);
        clearTimeout(timer);
        if (dummy && dummy[0] === 0) resolve(true);
        else socket.destroy();
      });
    });
    if (ready) return socket;
    await delay(120, undefined, { signal });
  }
  throw new Error('Нет ответа от сервера scrcpy на Android.');
}

async function mirrorStream(client, serial, jar, video, audio, signal, send) {
  const scid = crypto.randomInt(0x80000000).toString(16).padStart(8, '0');
  const remote = '/data/local/tmp/adb-studio-' + scid + '.jar';
  const args = serverArgs(remote, scid, video, audio);
  if (
    crypto
      .createHash('sha256')
      .update(await fs.readFile(jar))
      .digest('hex') !== hash
  )
    throw new Error('Контрольная сумма сервера scrcpy не совпала. Переустановите VSIX.');
  signal.throwIfAborted();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const opts = { serial, signal: controller.signal, quiet: true };
  const clean = { serial, quiet: true, timeoutMs: 4000, allowFailure: true };
  let port,
    log = '',
    server,
    videoSocket,
    audioSocket;
  try {
    await client.run(['push', jar, remote], opts);
    assertShellSuccess(await client.shell(serial, ['chmod', '444', remote], opts));
    // Let adb finish allocating the port so even a cancellation can remove this exact mapping.
    const forward = await client.run(['forward', 'tcp:0', 'localabstract:scrcpy_' + scid], { serial, timeoutMs: 6000 });
    const number = forward.stdout.trim();
    if (!/^\d{1,5}$/.test(number) || +number < 1 || +number > 65535)
      throw new Error('ADB не вернул номер порта scrcpy.');
    port = +number;
    controller.signal.throwIfAborted();
    server = client
      .shell(serial, args, {
        ...opts,
        allowFailure: true,
        timeoutMs: 0,
        captureLimit: 16000,
        onChunk: chunk => {
          log = (log + chunk).slice(-16000);
        }
      })
      .then(
        r => {
          log = r.text || log;
        },
        e => {
          if (!controller.signal.aborted) log = e.message;
        }
      )
      .finally(stop);
    videoSocket = await openVideo(port, controller.signal);
    async function pipe(socket, codec) {
      for await (const packet of packets(socket, codec)) {
        controller.signal.throwIfAborted();
        if ((await send(packet)) === false) throw new Error('Окно пульта закрыто.');
      }
    }
    const streams = [pipe(videoSocket, video)];
    if (audio !== 'off') {
      audioSocket = net.createConnection({ host: '127.0.0.1', port, signal: controller.signal });
      streams.push(pipe(audioSocket, audioMode(audio).codec));
    }
    await Promise.race(streams);
  } catch (e) {
    if (!signal.aborted) {
      const detail = diagnostics(log);
      const cause = controller.signal.aborted && detail ? detail : [e.message, detail].filter(Boolean).join(' · ');
      throw new Error(cause + (audio === 'off' ? '' : ' Попробуйте без звука.'));
    }
  } finally {
    signal.removeEventListener('abort', stop);
    videoSocket?.destroy();
    audioSocket?.destroy();
    stop();
    await Promise.allSettled([
      server,
      port && client.run(['forward', '--remove', 'tcp:' + port], clean),
      client.shell(serial, ['rm', '-f', remote], clean)
    ]);
  }
}
module.exports = { audioModes, audioMode, audioArgs, serverArgs, serverFile, diagnostics, packets, mirrorStream };
