'use strict';
const vscode = require('vscode');
const path = require('node:path');
const crypto = require('node:crypto');
const { view } = require('./web');
const { sample, followLog, RotatingLog } = require('./telemetry');
const { setTimeout: delay } = require('node:timers/promises');
const { assertShellSuccess } = require('./adb');

function observerTools({ context, client, requireDevice, defaultFile, pickApp }) {
  async function monitor() {
    const serial = await requireDevice();
    if (!serial) return;
    const panel = view(
      context,
      'monitor',
      'Монитор · ' + serial,
      'monitor',
      `<header class="bar"><h1>Ресурсы Android</h1>
      <div class="row"><button id="app">Выбрать приложение</button><button id="pause">Пауза</button></div></header>
      <div id="status"></div><div class="stats" id="stats"></div>
      <section class="box"><h2>Термодатчики</h2><pre id="temp"></pre></section><br>
      <section class="box"><h2>Процессы по загрузке CPU</h2><pre id="processes"></pre></section>
      <p class="small">Последние 60 измерений. Сеть суммируется по интерфейсам. FPS оценивается по истории кадров интерфейса приложения. Ток берётся из current_now (мкА). Прочерк — нет данных.</p>`
    );
    const ctrl = new AbortController();
    let pkg,
      paused = false,
      previous,
      started = false;
    const post = data => !ctrl.signal.aborted && panel.webview.postMessage(data);
    panel.onDidDispose(() => ctrl.abort());
    async function loop() {
      while (!ctrl.signal.aborted) {
        if (panel.visible && !paused) {
          const selected = pkg;
          try {
            const result = await sample(client, serial, selected, previous, ctrl.signal);
            if (selected === pkg && !paused) {
              previous = result;
              post({ result, serial, pkg });
            }
          } catch (e) {
            post({ error: e.message });
          }
        }
        await delay(2000, null, { signal: ctrl.signal }).catch(() => {});
      }
    }
    panel.webview.onDidReceiveMessage(async m => {
      if (m.type === 'ready' && !started) {
        started = true;
        void loop();
      }
      if (m.type === 'pause') paused = !!m.value;
      if (m.type === 'app') {
        try {
          const app = await pickApp(serial);
          if (app) {
            pkg = app.package;
            previous = undefined;
            post({ reset: pkg });
          }
        } catch (e) {
          post({ error: e.message });
        }
      }
    });
  }
  async function logViewer() {
    const serial = await requireDevice();
    if (!serial) return;
    const panel = view(
      context,
      'logs',
      'Logcat · ' + serial,
      'logs',
      `<header class="bar"><h1>Logcat</h1><div class="row">
      <button id="app">Приложение</button><button id="pause">Пауза</button><button id="clear">Очистить окно</button><button id="save">Запись в файл</button></div></header>
      <div id="status"></div><div class="filters"><input id="pid" placeholder="PID"><input id="tag" placeholder="Тег">
      <select id="level" aria-label="Минимальный уровень"><option value="">Все</option><option>V</option><option>D</option><option>I</option><option>W</option><option>E</option><option>F</option></select>
      <input id="query" placeholder="Текст или выражение"><label><input id="regex" type="checkbox">Regex</label>
      <label><input id="crash" type="checkbox">Сбои / ANR</label></div><div id="info" class="small"></div><div class="console" id="log"></div>`
    );
    const ctrl = new AbortController(),
      signal = ctrl.signal;
    let pending = [],
      started = false,
      writer,
      crashes,
      pkg,
      pids = '',
      busy = false;
    const post = data => !signal.aborted && panel.webview.postMessage(data);
    const status = text => post({ status: text });
    const timer = setInterval(() => {
      if (!pending.length || signal.aborted) return;
      const lines = pending;
      pending = [];
      post({ lines });
      if (writer) {
        const batch = lines.map(l => l.text).join('\n') + '\n';
        const fail = e => {
          writer = crashes = undefined;
          post({ recording: false });
          status('Ошибка записи · ' + e.message);
        };
        writer.write(batch).catch(fail);
        if (lines.some(l => l.crash)) crashes.write(batch).catch(fail);
      }
    }, 220);
    async function refreshPid() {
      if (!pkg || busy || signal.aborted) return;
      const selected = pkg;
      busy = true;
      try {
        const r = await client.shell(serial, ['pidof', selected], {
          signal,
          quiet: true,
          allowFailure: true,
          timeoutMs: 4000
        });
        if (selected === pkg) {
          pids = r.stdout
            .trim()
            .split(/\s+/)
            .filter(v => /^\d+$/.test(v))
            .join(',');
          post({ pkg, pids });
        }
      } catch {
      } finally {
        busy = false;
      }
    }
    const pidTimer = setInterval(refreshPid, 3000);
    panel.onDidDispose(() => {
      clearInterval(timer);
      clearInterval(pidTimer);
      ctrl.abort();
    });
    panel.webview.onDidReceiveMessage(async m => {
      try {
        if (m.type === 'ready' && !started) {
          started = true;
          void followLog(
            client,
            serial,
            signal,
            l => {
              if (pending.length < 3500) pending.push(l);
            },
            status
          );
        }
        if (m.type === 'app') {
          if (pkg) {
            pkg = undefined;
            post({ pkg: '', pids: '' });
            return;
          }
          pkg = (await pickApp(serial))?.package;
          await refreshPid();
        }
        if (m.type === 'save') {
          if (writer) {
            writer = crashes = undefined;
            post({ recording: false });
            status('Запись завершена');
            return;
          }
          const dest = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            title: 'Папка для полного журнала и сбоев. Журнал может содержать личные данные.'
          });
          if (!dest) return;
          const base = path.join(dest[0].fsPath, 'logcat-' + Date.now());
          writer = new RotatingLog(base + '.log');
          crashes = new RotatingLog(base + '-crashes.log');
          status('Полный поток · ' + base + '.log · ротация по 5 МБ');
          post({ recording: true });
        }
      } catch (e) {
        status(e.message);
      }
    });
  }
  async function trace() {
    const serial = await requireDevice();
    if (!serial) return;
    const dest = await vscode.window.showSaveDialog({
      defaultUri: defaultFile('trace-' + Date.now() + '.perfetto-trace')
    });
    if (!dest) return;
    const file = '/data/misc/perfetto-traces/adb-studio-' + crypto.randomBytes(10).toString('hex') + '.perfetto-trace';
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Perfetto · 10 секунд' },
      async () => {
        try {
          assertShellSuccess(
            await client.shell(
              serial,
              ['perfetto', '--time', '10s', '--buffer', '32mb', '--out', file, 'sched', 'freq', 'gfx', 'view', 'wm'],
              { timeoutMs: 40000 }
            )
          );
          await client.run(['pull', file, dest.fsPath], { serial, timeoutMs: 120000 });
          vscode.window.showInformationMessage('Системная трасса сохранена · ' + dest.fsPath);
        } finally {
          await client.shell(serial, ['rm', '-f', file], { timeoutMs: 4000 }).catch(() => {});
        }
      }
    );
  }
  return { monitor, logViewer, trace };
}
module.exports = { observerTools };
