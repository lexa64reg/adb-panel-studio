'use strict';
const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const post = (type, data = {}) => vscode.postMessage({ ...data, type });
const screenBox = $('screen'),
  image = $('frame');
let timer,
  pending = false,
  auto = true,
  width = 0,
  height = 0,
  down,
  busy = false,
  live,
  generation = 0,
  oldUrl;
function status(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}
function refresh() {
  clearTimeout(timer);
  if (!live && !pending && !document.hidden) {
    pending = true;
    post('frame');
  }
}
function next(delay = Number($('rate').value)) {
  clearTimeout(timer);
  if (!live && auto && !document.hidden && !down) timer = setTimeout(refresh, delay);
}
function stopStream(error, restarting = false) {
  if (!live) return;
  const { player, timeout, id, audio } = live;
  live = undefined;
  clearTimeout(timeout);
  player?.close();
  post('stopStream', { id });
  $('live').hidden = true;
  $('stream').textContent = 'Поток scrcpy';
  $('muted').hidden = !error || audio === 'off';
  $('rate').disabled = $('reload').disabled = $('pause').disabled = false;
  $('size').textContent = '';
  $('empty').hidden = false;
  $('empty').textContent = 'Получаем изображение…';
  width = height = 0;
  pending = false;
  down = null;
  status(error ? error + ' Возврат к кадрам ADB.' : 'Кадры ADB', !!error);
  if (!restarting) refresh();
}
async function startStream() {
  if (live) stopStream(undefined, true);
  clearTimeout(timer);
  const id = ++generation,
    audio = $('audio').value;
  live = { id, audio };
  image.hidden = true;
  $('empty').hidden = false;
  $('empty').textContent = 'Подключение scrcpy…';
  $('stream').textContent = 'Кадры ADB';
  $('muted').hidden = true;
  $('rate').disabled = $('reload').disabled = $('pause').disabled = true;
  $('size').textContent = '';
  width = height = 0;
  down = null;
  status('Запуск · ' + $('audio').selectedOptions[0].textContent);
  const fail = message => {
    if (live?.id === id) stopStream(message);
  };
  try {
    live.timeout = setTimeout(() => fail('Нет видеокадров от scrcpy.'), 25000);
    live.player = window.createStreamPlayer(
      $('live'),
      audio,
      m => {
        if (live?.id !== id || live.meta === m) return;
        clearTimeout(live.timeout);
        live.meta = m;
        width = m.nativeWidth;
        height = m.nativeHeight;
        down = null;
        $('live').hidden = false;
        $('empty').hidden = true;
        $('size').textContent =
          width + ' × ' + height + ' · scrcpy ' + m.codec.toUpperCase() + ' · ' + m.width + ' × ' + m.height;
        status('Встроенная трансляция · ' + $('audio').selectedOptions[0].textContent + ' · мышь и клавиатура активны');
      },
      fail
    );
    const codec = await live.player.chooseVideo();
    if (live?.id === id) post('startStream', { id, codec, audio });
  } catch (e) {
    fail(e.message);
  }
}
$('stream').onclick = () => (live ? stopStream() : startStream());
$('audio').onchange = () => {
  post('audioMode', { id: $('audio').value });
  $('muted').hidden = true;
  if (live) startStream();
};
$('muted').onclick = () => {
  $('audio').value = 'off';
  post('audioMode', { id: 'off' });
  startStream();
};
function point(e, clamp = false) {
  const box = screenBox.getBoundingClientRect();
  if (!width || !height || !box.width || !box.height) return;
  const scale = Math.min(box.width / width, box.height / height);
  const x = (e.clientX - box.left - box.width / 2) / (width * scale) + 0.5;
  const y = (e.clientY - box.top - box.height / 2) / (height * scale) + 0.5;
  if (!clamp && (x < 0 || y < 0 || x > 1 || y > 1)) return;
  return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
}
let textTimer,
  buffered = '',
  sentValue;
function flush() {
  clearTimeout(textTimer);
  if (buffered) {
    post('text', { value: buffered });
    buffered = '';
  }
}
function send(a) {
  if (busy) return;
  flush();
  post('action', { action: a, width, height });
}
const key = key => send({ type: 'key', key });
screenBox.onpointerdown = e => {
  if (e.button !== 0 || down || busy) return;
  const p = point(e);
  if (!p) return;
  e.preventDefault();
  screenBox.focus();
  screenBox.setPointerCapture(e.pointerId);
  down = { p, start: performance.now(), x: e.clientX, y: e.clientY, id: e.pointerId };
};
screenBox.onpointermove = e => {
  const p = point(e);
  $('position').textContent = p
    ? Math.min(width - 1, Math.floor(p.x * width)) + ', ' + Math.min(height - 1, Math.floor(p.y * height))
    : '';
};
screenBox.onpointerup = e => {
  if (!down || down.id !== e.pointerId) return;
  const d = down;
  down = null;
  const to = point(e, true);
  if (!to) return next();
  const ms = Math.min(10000, Math.max(30, Math.round(performance.now() - d.start)));
  const still = Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6;
  send(still && ms < 450 ? { type: 'tap', ...d.p } : { type: 'swipe', ...d.p, to: still ? d.p : to, ms });
  next(170);
};
screenBox.onpointercancel = () => {
  down = null;
  next();
};
screenBox.oncontextmenu = e => {
  e.preventDefault();
  key('BACK');
};
let lastWheel = 0;
screenBox.addEventListener(
  'wheel',
  e => {
    const p = point(e);
    if (!p || e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (performance.now() - lastWheel < 240) return;
    lastWheel = performance.now();
    const y = Math.max(0.26, Math.min(0.74, p.y));
    send({ type: 'swipe', x: p.x, y, to: { x: p.x, y: y - Math.sign(e.deltaY) * 0.24 }, ms: 200 });
  },
  { passive: false }
);
const keymap = {
  Escape: 'BACK',
  Enter: 'ENTER',
  Backspace: 'DEL',
  Delete: 'FORWARD_DEL',
  Tab: 'TAB',
  Home: 'MOVE_HOME',
  End: 'MOVE_END',
  PageUp: 'PAGE_UP',
  PageDown: 'PAGE_DOWN',
  ArrowUp: 'DPAD_UP',
  ArrowDown: 'DPAD_DOWN',
  ArrowLeft: 'DPAD_LEFT',
  ArrowRight: 'DPAD_RIGHT'
};
screenBox.onkeydown = e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || busy || (e.key === 'Tab' && e.shiftKey)) return;
  if (Object.hasOwn(keymap, e.key)) {
    e.preventDefault();
    key(keymap[e.key]);
  } else if (e.key.length === 1 && $('keyboard').checked) {
    e.preventDefault();
    clearTimeout(textTimer);
    buffered += e.key;
    textTimer = setTimeout(flush, 230);
    status('Ввод с клавиатуры ПК');
  }
};
screenBox.onblur = flush;
screenBox.onpaste = e => {
  if (!$('keyboard').checked || busy) return;
  e.preventDefault();
  flush();
  const value = e.clipboardData?.getData('text/plain');
  if (value) post('text', { value });
};
$('send').onclick = () => {
  if ($('text').value && !busy) {
    sentValue = $('text').value;
    post('text', { value: sentValue, manual: true });
    $('send').disabled = true;
  }
};
$('text').onkeydown = e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('send').click();
  }
};
$('pause').onclick = () => {
  auto = !auto;
  $('pause').textContent = auto ? 'Пауза' : 'Продолжить';
  if (auto) refresh();
  else clearTimeout(timer);
};
$('reload').onclick = refresh;
$('rate').onchange = () => next(0);
document.onvisibilitychange = () => {
  if (document.hidden && live) stopStream();
  if (auto) next(0);
};
for (const el of document.querySelectorAll('[data-key]'))
  el.onclick = () => {
    key(el.dataset.key);
    screenBox.focus();
  };
for (const id of ['record', 'play', 'stop', 'save', 'video']) $(id).onclick = () => post(id);
$('scrcpy').onclick = () => post('scrcpy', { audio: $('audio').value });
window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'audioMode' && m.id !== $('audio').value) {
    $('audio').value = m.id;
    if (live) startStream();
  }
  if (live && m.id === live.id) {
    if (m.type === 'streamError') return stopStream(m.error);
    if (m.type === 'streamStopped') return stopStream();
    if (m.type === 'session') {
      width = height = 0;
      down = null;
    }
    live.player?.receive(m);
  }
  if (live && (m.type === 'frame' || m.type === 'frameError')) return;
  if (m.type === 'frame') {
    const url = URL.createObjectURL(new Blob([m.bytes], { type: 'image/png' }));
    image.onload = () => {
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      oldUrl = url;
      if (live) return;
      if (width !== image.naturalWidth || height !== image.naturalHeight) down = null;
      width = image.naturalWidth;
      height = image.naturalHeight;
      image.hidden = false;
      $('empty').hidden = true;
      pending = false;
      $('size').textContent = width + ' × ' + height + '  ·  ' + m.ms + ' мс';
      next();
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      pending = false;
      status('Не удалось показать PNG', true);
      next(2500);
    };
    image.src = url;
  }
  if (m.type === 'frameError') {
    pending = false;
    down = null;
    width = height = 0;
    image.hidden = true;
    $('empty').hidden = false;
    $('empty').textContent = m.error;
    next(3000);
  }
  if (m.type === 'identity') {
    $('device').textContent = m.serial;
    if (m.audio) $('audio').value = m.audio;
  }
  if (m.type === 'status') status(m.message, m.error);
  if (m.type === 'textDone') {
    $('send').disabled = false;
    if (m.ok && sentValue === $('text').value) $('text').value = '';
    sentValue = undefined;
  }
  if (m.type === 'macro') {
    busy = m.playing;
    $('record').textContent = m.recording ? 'Сохранить · ' + m.count : 'Запись';
    $('record').classList.toggle('active', m.recording);
    $('record').disabled = busy;
    $('play').disabled = busy || m.recording;
    $('stop').disabled = !busy && !m.recording;
  }
  if (m.type === 'sent' && auto) next(110);
});
post('ready');
refresh();
