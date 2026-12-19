'use strict';
const vscode = acquireVsCodeApi(),
  $ = id => document.getElementById(id);
const labels = {
  cpu: ['CPU', '%'],
  ram: ['Занято RAM', 'МБ'],
  free: ['Доступно RAM', 'МБ'],
  battery: ['Заряд', '%'],
  temp: ['Температура батареи', '°C'],
  voltage: ['Напряжение', 'В'],
  current: ['Ток', 'мА'],
  download: ['Приём', 'КиБ/с'],
  upload: ['Передача', 'КиБ/с'],
  app: ['Приложение · PSS', 'МБ'],
  fps: ['Кадры приложения', 'FPS']
};
const graphs = {};
for (const [id, [label]] of Object.entries(labels)) {
  const box = document.createElement('section');
  box.className = 'box stat';
  const h = document.createElement('h2'),
    value = document.createElement('strong'),
    canvas = document.createElement('canvas');
  canvas.width = 450;
  canvas.height = 104;
  h.textContent = label;
  value.textContent = '—';
  box.append(h, value, canvas);
  $('stats').append(box);
  graphs[id] = { value, canvas, points: [] };
}
let paused = false;
$('app').onclick = () => vscode.postMessage({ type: 'app' });
$('pause').onclick = () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Продолжить' : 'Пауза';
  vscode.postMessage({ type: 'pause', value: paused });
};
window.onmessage = ({ data: m }) => {
  if (m.error) {
    $('status').textContent = m.error;
    return;
  }
  if (m.reset) {
    graphs.app.points = [];
    graphs.fps.points = [];
    $('app').textContent = m.reset;
    return;
  }
  const r = m.result;
  $('status').textContent = m.serial + '  ·  ' + new Date(r.time).toLocaleTimeString() + '  ·  ' + (m.pkg || 'система');
  $('temp').textContent =
    r.temperatures.map(([k, v]) => k + '  ' + v + ' °C').join('     ') || 'Нет доступных показаний';
  $('processes').textContent = r.processes || 'Служба cpuinfo недоступна';
  for (const [id, v] of Object.entries(r.stats)) {
    const { value, canvas, points } = graphs[id];
    points.push(v);
    if (points.length > 60) points.shift();
    value.textContent = Number.isFinite(v) ? v + ' ' + labels[id][1] : '—';
    const ctx = canvas.getContext('2d'),
      max = Math.max(1, ...points.map(x => Math.abs(x)));
    ctx.clearRect(0, 0, 450, 104);
    ctx.strokeStyle = getComputedStyle(canvas).color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    let drawn = false;
    points.forEach((y, i) => {
      if (!Number.isFinite(y)) {
        drawn = false;
        return;
      }
      const x = 448 - (points.length - 1 - i) * 7.5,
        h = 100 - (Math.abs(y) / max) * 96;
      if (!drawn) ctx.moveTo(x - 3, h);
      ctx.lineTo(x, h);
      drawn = true;
    });
    ctx.stroke();
  }
};
vscode.postMessage({ type: 'ready' });
