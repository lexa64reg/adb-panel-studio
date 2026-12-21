'use strict';
const { quoteShell, assertShellSuccess, CancelledError } = require('./adb');
const { withDex } = require('./android-helper');

const keys = {
  HOME: 3,
  BACK: 4,
  APP_SWITCH: 187,
  MENU: 82,
  NOTIFICATION: 83,
  SETTINGS: 176,
  CAMERA: 27,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  DPAD_CENTER: 23,
  TAB: 61,
  ENTER: 66,
  DEL: 67,
  FORWARD_DEL: 112,
  MOVE_HOME: 122,
  MOVE_END: 123,
  ESCAPE: 111,
  SPACE: 62,
  WAKEUP: 224,
  SLEEP: 223,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  VOLUME_MUTE: 164,
  MEDIA_PLAY_PAUSE: 85,
  MEDIA_NEXT: 87,
  MEDIA_PREVIOUS: 88,
  PAGE_UP: 92,
  PAGE_DOWN: 93
};
function dimensions(buf) {
  if (
    !Buffer.isBuffer(buf) ||
    buf.length < 33 ||
    buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    buf.toString('ascii', 12, 16) !== 'IHDR' ||
    buf.toString('ascii', buf.length - 8, buf.length - 4) !== 'IEND'
  )
    throw new Error('Android не вернул полный кадр PNG. Проверьте доступ к screencap.');
  const width = buf.readUInt32BE(16),
    height = buf.readUInt32BE(20);
  if (!width || !height || width * height > 40000000) throw new Error('Недопустимый размер кадра.');
  return { width, height };
}
function capture(client, serial, signal) {
  return new Promise((resolve, reject) => {
    if (!serial || signal?.aborted) return reject(new CancelledError());
    const child = client.spawn(client.executable, ['-s', serial, 'exec-out', 'screencap', '-p'], {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const chunks = [];
    let size = 0,
      error = '',
      done = false;
    client.children.add(child);
    const finish = err => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      client.children.delete(child);
      if (err) {
        child.kill();
        reject(err);
        return;
      }
      try {
        const png = Buffer.concat(chunks);
        resolve({ ...dimensions(png), png });
      } catch (e) {
        reject(e);
      }
    };
    const abort = () => finish(new CancelledError());
    const timer = setTimeout(() => finish(new Error('Тайм-аут захвата. Проверьте USB или сеть.')), 20000);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', data => {
      size += data.length;
      if (size > 40 * 1024 * 1024) return finish(new Error('Кадр больше 40 МБ.'));
      chunks.push(data);
    });
    child.stderr.on('data', b => {
      error = (error + b.toString()).slice(-400);
    });
    child.once('error', finish);
    child.once('close', code => finish(code ? new Error(error || 'Ошибка screencap') : undefined));
  });
}
function coordinate(value, length) {
  if (!Number.isFinite(value) || value < 0 || value > 1 || !Number.isInteger(length) || length < 1)
    throw new Error('Координата вне экрана.');
  return String(Math.min(length - 1, Math.floor(value * length)));
}
function gesture(action, frame) {
  if (action.type === 'key' && Object.hasOwn(keys, action.key)) return ['input', 'keyevent', String(keys[action.key])];
  if (!frame || !['tap', 'swipe'].includes(action.type)) throw new Error('Обновите изображение экрана.');
  const point = p => [coordinate(p.x, frame.width), coordinate(p.y, frame.height)];
  if (action.type === 'tap') return ['input', 'tap', ...point(action)];
  if (!Number.isInteger(action.ms) || action.ms < 30 || action.ms > 10000) throw new Error('Недопустимое время жеста.');
  return ['input', 'swipe', ...point(action), ...point(action.to), String(action.ms)];
}
function validateMacro(steps) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 200)
    throw new Error('Макрос должен содержать 1–200 действий.');
  return steps.map(s => {
    gesture(s, { width: 100, height: 100 });
    if (!Number.isInteger(s.delay) || s.delay < 0 || s.delay > 10000) throw new Error('Недопустимая задержка.');
    return s;
  });
}
function needsClipboard(text) {
  return !/^[a-zA-Z0-9 ._\-@/,:+!?]+$/.test(text);
}
async function sendText(client, serial, text, helper, allowClipboard) {
  if (typeof text !== 'string' || !text.length || text.length > 16000 || text.includes('\0'))
    throw new Error('Для ввода нужно от 1 до 16000 символов.');
  const options = { serial, quiet: true, timeoutMs: 20000 };
  if (!needsClipboard(text)) {
    const script = 'exec input text ' + quoteShell(text.replace(/ /g, '%s')) + '\n';
    try {
      assertShellSuccess(await client.run(['shell', '-T', 'sh'], { ...options, input: script }));
    } catch {
      throw new Error('Устройство не приняло текст через input. Проверьте фокус и права ADB.');
    }
    return true;
  }
  if (!(await allowClipboard())) return false;
  await withDex(client, serial, helper, 'text', async launch => {
    const cmd = [...launch, 'adbpanel.TextCtl'].map(quoteShell).join(' ');
    const r = await client.run(['shell', '-T', cmd], {
      ...options,
      input: Buffer.from(text).toString('base64') + '\n',
      allowFailure: true
    });
    if (r.code !== 0 || !r.stdout.includes('ADB_DEVICE_CLIP_WRITTEN'))
      throw new Error('Android запретил вставку. Попробуйте scrcpy с клавиатурой UHID и нужной раскладкой Android.');
    assertShellSuccess(await client.shell(serial, ['input', 'keyevent', '279'], { quiet: true }));
  });
  return true;
}
function scrcpyArgs(serial, config, recording) {
  if (
    !serial ||
    ![0, 720, 1080, 1440, 1920, 2560, 3840].includes(config.size) ||
    ![15, 30, 60, 90, 120].includes(config.fps) ||
    ![2, 4, 8, 12, 16, 24, 32].includes(config.mbps)
  )
    throw new Error('Проверьте параметры scrcpy.');
  return [
    '--serial=' + serial,
    '--window-title=ADB Device Studio · ' + serial,
    '--no-clipboard-autosync',
    '--max-fps=' + config.fps,
    '--video-bit-rate=' + config.mbps + 'M',
    ...(config.size ? ['--max-size=' + config.size] : []),
    ...require('./scrcpy').audioArgs(config.audioMode || 'off', true),
    ...(config.uhid ? ['--keyboard=uhid'] : []),
    ...(recording ? ['--record=' + recording] : [])
  ];
}
module.exports = { keys, capture, dimensions, gesture, needsClipboard, sendText, validateMacro, scrcpyArgs };
