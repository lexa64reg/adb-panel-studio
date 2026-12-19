'use strict';
const vscode = acquireVsCodeApi(),
  $ = id => document.getElementById(id);
let rows = [],
  paused = false,
  pkg = '',
  pids = [],
  dirty = true;
for (const el of document.querySelectorAll('input,select'))
  el.oninput = () => {
    dirty = true;
  };
for (const id of ['app', 'save']) $(id).onclick = () => vscode.postMessage({ type: id });
$('clear').onclick = () => {
  rows = [];
  $('log').replaceChildren();
};
$('pause').onclick = () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Продолжить' : 'Пауза';
  dirty = true;
};
window.onmessage = ({ data: m }) => {
  if (m.status) $('status').textContent = m.status;
  if ('recording' in m) $('save').textContent = m.recording ? 'Остановить запись' : 'Запись в файл';
  if ('pkg' in m) {
    pkg = m.pkg;
    pids = m.pids.split(',').filter(Boolean);
    $('app').textContent = pkg ? '× ' + pkg : 'Приложение';
    dirty = true;
  }
  if (m.lines) {
    rows = rows.concat(m.lines).slice(-6000);
    dirty = true;
  }
};
setInterval(() => {
  if (!dirty || paused || document.hidden) return;
  dirty = false;
  const query = $('query').value,
    tag = $('tag').value.toLowerCase(),
    pid = $('pid').value,
    levels = 'VDIWEFA',
    min = levels.indexOf($('level').value);
  let re;
  if ($('regex').checked && query) {
    try {
      if (query.length > 120 || /\\[1-9]|\([^)]*[+*{|][^)]*\)[+*{]/.test(query))
        throw Error('Слишком сложное выражение');
      re = new RegExp(query, 'i');
    } catch (e) {
      $('info').textContent = e.message;
      return;
    }
  }
  const lines = rows.filter(
    l =>
      (!pid || l.pid === pid) &&
      (!pkg || pids.includes(l.pid) || l.text.includes(pkg)) &&
      (!tag || l.tag.toLowerCase().includes(tag)) &&
      (!$('level').value || levels.indexOf(l.level) >= min) &&
      (!$('crash').checked || l.crash || l.tag === 'AndroidRuntime') &&
      (!query || (re ? re.test(l.text) : l.text.toLowerCase().includes(query.toLowerCase())))
  );
  const box = $('log'),
    end = box.scrollTop + box.clientHeight >= box.scrollHeight - 22;
  const fragment = document.createDocumentFragment();
  for (const l of lines.slice(-400)) {
    const el = document.createElement('div');
    el.className = l.crash ? 'E' : l.level;
    el.textContent = l.text;
    fragment.append(el);
  }
  box.replaceChildren(fragment);
  if (end) box.scrollTop = box.scrollHeight;
  $('info').textContent =
    'Найдено ' + lines.length + ' из ' + rows.length + ' · показаны последние 400 · фильтры применяются только к окну';
}, 350);
vscode.postMessage({ type: 'ready' });
