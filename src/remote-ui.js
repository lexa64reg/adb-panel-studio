'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { capture, sendText, validateMacro, gesture, scrcpyArgs } = require('./remote');
const { view } = require('./web');
const { assertShellSuccess } = require('./adb');
const { serverFile, audioMode, audioModes, diagnostics, mirrorStream } = require('./scrcpy');

function layout() {
  const keys = [
    ['MENU', 'Меню'],
    ['DPAD_UP', '↑'],
    ['SETTINGS', 'Настр.'],
    ['DPAD_LEFT', '←'],
    ['DPAD_CENTER', 'OK'],
    ['DPAD_RIGHT', '→'],
    ['NOTIFICATION', 'Шторка'],
    ['DPAD_DOWN', '↓'],
    ['CAMERA', 'Камера'],
    ['BACK', 'Назад'],
    ['HOME', 'Домой'],
    ['APP_SWITCH', 'Обзор'],
    ['VOLUME_DOWN', 'Звук −'],
    ['VOLUME_MUTE', 'Без зв.'],
    ['VOLUME_UP', 'Звук +'],
    ['MEDIA_PREVIOUS', '⏮'],
    ['MEDIA_PLAY_PAUSE', '⏯'],
    ['MEDIA_NEXT', '⏭'],
    ['WAKEUP', 'Будить'],
    ['SLEEP', 'Сон'],
    ['DEL', '⌫']
  ];
  return `<header class="bar"><div><h1>Пульт Android</h1><span id="device" class="small"></span></div>
    <div class="row"><button id="save">Снимок</button><button id="video">Записать MP4</button><button id="scrcpy" title="Нужна отдельная программа scrcpy">Отдельное окно ↗</button></div></header>
    <main class="remote"><div class="stage">
    <div class="row mode"><button class="primary" id="stream" title="Передавать видео внутри VS Code">Поток scrcpy</button>
    <label>Звук <select id="audio" aria-label="Звук scrcpy">${audioModes.map(m => '<option value="' + m.id + '">' + m.label + '</option>').join('')}</select></label>
    <button id="muted" hidden>Повторить без звука</button></div>
    <div id="screen" class="screen" tabindex="0" role="application" aria-label="Экран Android. Shift Tab для выхода">
    <span id="empty">Получаем изображение…</span><img hidden id="frame" draggable="false" alt="Снимок экрана устройства">
    <canvas hidden id="live" aria-label="Поток scrcpy"></canvas></div>
    <div class="bar"><div class="row"><button id="pause">Пауза</button><button id="reload" title="Получить свежий снимок">↻</button>
    <select aria-label="Пауза между кадрами" id="rate"><option value="50">Быстро</option><option value="300" selected>Обычно</option><option value="1500">Экономно</option></select></div>
    <span class="small" id="size"></span><span class="small" id="position"></span></div>
    <div id="status" role="status">Клик — касание · удержание — долгое нажатие · колесо — прокрутка · ПКМ — назад</div></div>
    <aside class="pane"><section class="box"><h2>Пульт</h2><div class="pad">
    ${keys.map(([k, v]) => '<button data-key="' + k + '" class="' + (v === 'OK' ? 'primary' : v.length === 1 ? 'arrow' : '') + '">' + v + '</button>').join('')}</div></section>
    <section class="box"><h2>Текст с компьютера</h2>
    <label><input id="keyboard" type="checkbox" checked> Печатать на экране</label>
    <textarea id="text" rows="3" maxlength="16000" aria-label="Текст для ввода" placeholder="Напишите или вставьте текст…"></textarea>
    <button class="primary" id="send">Ввести · Ctrl + Enter</button>
    <small>Выберите поле на Android. Русский текст вставляется через буфер Android. Не вводите секреты. Shift + Tab возвращает фокус.</small></section>
    <section class="box"><h2>Макросы</h2><div class="row"><button id="record">Запись</button><button id="play">Запуск</button><button id="stop" disabled>Стоп</button></div>
    <small>Записываются жесты, кнопки и паузы. Текст в макросы не попадает.</small></section></aside></main>`;
}
function remoteTools(d) {
  const { context, client, requireDevice, confirm, configuration, input, defaultFile } = d;
  const panels = new Map(),
    tasks = new Set(),
    players = new Set();
  d.state.shutdown.push(() => {
    for (const p of panels.values()) p.dispose();
    return Promise.allSettled([...tasks]);
  });
  const helper = vscode.Uri.joinPath(context.extensionUri, 'assets', 'text-helper.dex').fsPath;
  const jar = vscode.Uri.joinPath(context.extensionUri, 'assets', serverFile).fsPath;
  const savedAudio = serial => context.globalState.get('mirrorAudio:' + serial, 'off');
  async function saveAudio(serial, id) {
    await context.globalState.update('mirrorAudio:' + serial, audioMode(id).id);
    panels.get(serial)?.webview.postMessage({ type: 'audioMode', id });
  }
  async function chooseAudio(serial) {
    const choice = await vscode.window.showQuickPick(
      audioModes.map(m => ({
        ...m,
        description: m.id === savedAudio(serial) ? 'Сейчас' : ''
      })),
      { title: 'Звук scrcpy · ' + serial, placeHolder: 'При ошибках AudioEncoder начните без звука или выберите RAW' }
    );
    if (!choice) return;
    await saveAudio(serial, choice.id);
    return choice.id;
  }
  async function scrcpy(serial, ask = false, audio = savedAudio(serial)) {
    const cfg = configuration();
    let config = context.globalState.get('mirrorOptions', { fps: 60, size: 1920, mbps: 8, uhid: false });
    let recording;
    if (ask) {
      audio = await chooseAudio(serial);
      if (!audio) return;
      config = { ...config };
      delete config.audio;
      for (const [k, title, values] of [
        ['size', 'Максимальная сторона, px (0 — исходная)', [0, 720, 1080, 1440, 1920, 2560, 3840]],
        ['fps', 'Максимальный FPS', [15, 30, 60, 90, 120]],
        ['mbps', 'Битрейт видео, Мбит/с', [2, 4, 8, 12, 16, 24, 32]]
      ]) {
        const chosen = await vscode.window.showQuickPick(
          values.map(v => ({ label: String(v), description: v === config[k] ? 'Сейчас' : '', v })),
          { title }
        );
        if (!chosen) return;
        config[k] = chosen.v;
      }
      const opts = await vscode.window.showQuickPick(
        [
          { label: 'Физическая клавиатура UHID · выберите раскладку в Android', k: 'uhid', picked: config.uhid },
          { label: 'Сохранить запись в MP4', k: 'video' }
        ],
        { canPickMany: true, title: 'Параметры scrcpy' }
      );
      if (!opts) return;
      config.uhid = opts.some(o => o.k === 'uhid');
      if (opts.some(o => o.k === 'video')) {
        recording = (
          await vscode.window.showSaveDialog({
            defaultUri: defaultFile('mirror-' + Date.now() + '.mp4'),
            filters: { MP4: ['mp4'] }
          })
        )?.fsPath;
        if (!recording) return;
      }
      await context.globalState.update('mirrorOptions', config);
    }
    const args = scrcpyArgs(serial, { ...config, audioMode: audio }, recording);
    const executable = cfg.get('scrcpyPath', '').trim() || 'scrcpy';
    const proc = spawn(executable, args, {
      windowsHide: true,
      shell: false,
      env: { ...process.env, ADB: client.executable },
      stdio: ['ignore', 'ignore', 'pipe']
    });
    players.add(proc);
    let error = '';
    proc.stderr.on('data', b => {
      error = (error + b.toString()).slice(-16000);
    });
    proc.once('error', async () => {
      players.delete(proc);
      const pick = await vscode.window.showWarningMessage(
        'Укажите исполняемый файл scrcpy 2+ или скачайте официальную сборку.',
        'Выбрать файл',
        'Скачать scrcpy'
      );
      if (pick === 'Скачать scrcpy')
        return vscode.env.openExternal(vscode.Uri.parse('https://github.com/Genymobile/scrcpy/releases/latest'));
      if (pick === 'Выбрать файл') {
        const file = (
          await vscode.window.showOpenDialog({ canSelectMany: false, title: 'Исполняемый файл scrcpy' })
        )?.[0];
        if (file) {
          await cfg.update('scrcpyPath', file.fsPath, vscode.ConfigurationTarget.Global);
          vscode.window.showInformationMessage('Путь к scrcpy сохранён. Запустите трансляцию ещё раз.');
        }
      }
    });
    proc.once('close', async code => {
      if (!players.delete(proc) || !code || proc.killed) return;
      const retry = 'Повторить без звука';
      const answer = await vscode.window.showErrorMessage(
        'scrcpy · ' + serial + ' · ' + (diagnostics(error) || code),
        ...(audio !== 'off' ? [retry] : [])
      );
      if (answer === retry) {
        await saveAudio(serial, 'off');
        await scrcpy(serial, false, 'off');
      }
    });
  }
  async function video(serial) {
    const length = await input('Продолжительность записи, секунд (1–180)', '30', v =>
      /^\d+$/.test(v) && +v > 0 && +v <= 180 ? undefined : 'От 1 до 180'
    );
    if (!length) return;
    const target = await vscode.window.showSaveDialog({
      defaultUri: defaultFile('android-' + Date.now() + '.mp4'),
      filters: { MP4: ['mp4'] }
    });
    if (!target) return;
    const name = '/sdcard/adb-studio-' + crypto.randomBytes(10).toString('hex') + '.mp4';
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Запись Android · ' + serial + ' · ' + length + ' с' },
      async () => {
        try {
          assertShellSuccess(
            await client.shell(serial, ['screenrecord', '--time-limit', String(+length), name], {
              timeoutMs: +length * 1000 + 30000
            })
          );
          await client.run(['pull', name, target.fsPath], { serial, timeoutMs: 300000 });
          if (!(await fs.stat(target.fsPath)).size) throw new Error('Видеофайл пуст.');
          vscode.window.showInformationMessage('Запись сохранена · ' + target.fsPath);
        } finally {
          await client.shell(serial, ['rm', '-f', name], { timeoutMs: 5000 }).catch(() => {});
        }
      }
    );
  }
  async function remote() {
    const serial = await requireDevice();
    if (!serial) return;
    if (panels.has(serial)) return panels.get(serial).reveal();
    const panel = view(context, 'remote', 'Пульт · ' + serial, 'remote', layout());
    panels.set(serial, panel);
    const controller = new AbortController(),
      signal = controller.signal;
    let frame,
      live,
      reading = false,
      allowed = false,
      queue = Promise.resolve(),
      recording,
      last,
      playback,
      count = 0;
    const post = data => !signal.aborted && panel.webview.postMessage(data);
    const status = (message, error = false) => post({ type: 'status', message, error });
    const macroState = () =>
      post({ type: 'macro', recording: !!recording, count: recording?.length || 0, playing: !!playback });
    panel.onDidDispose(() => {
      live?.ctrl.abort();
      controller.abort();
      playback?.abort();
      panels.delete(serial);
    });
    async function read() {
      if (reading || signal.aborted || live) return;
      reading = true;
      const start = Date.now();
      try {
        const snapshot = await capture(client, serial, signal);
        if (live) return;
        frame = snapshot;
        post({
          type: 'frame',
          bytes: frame.png.buffer.slice(frame.png.byteOffset, frame.png.byteOffset + frame.png.byteLength),
          ms: Date.now() - start
        });
      } catch (e) {
        if (live) return;
        frame = undefined;
        post({ type: 'frameError', error: e.message });
      } finally {
        reading = false;
      }
    }
    async function startStream({ id, codec, audio }) {
      live?.ctrl.abort();
      const session = { id, ctrl: new AbortController() };
      live = session;
      try {
        await mirrorStream(client, serial, jar, codec, audio, session.ctrl.signal, async packet => {
          if (live !== session || !panel.visible) return false;
          if (packet.type === 'session') {
            // The video may be scaled. Input must use Android's actual display dimensions.
            const snapshot = await capture(client, serial, session.ctrl.signal).catch(async e => {
              const info = await client.shell(serial, ['wm', 'size'], { signal: session.ctrl.signal, quiet: true });
              const size = [...info.stdout.matchAll(/(\d+)x(\d+)/g)].at(-1);
              if (!size) throw e;
              let width = Number(size[1]),
                height = Number(size[2]);
              if (packet.width > packet.height !== width > height) [width, height] = [height, width];
              return { width, height };
            });
            if (live !== session) return false;
            frame = snapshot;
            packet.nativeWidth = frame.width;
            packet.nativeHeight = frame.height;
          }
          return post({ ...packet, id });
        });
      } catch (e) {
        if (live === session) post({ type: 'streamError', id, error: e.message });
      } finally {
        if (live === session) live = undefined;
      }
    }
    function stopStream() {
      live?.ctrl.abort();
      live = undefined;
    }
    panel.onDidChangeViewState(() => {
      if (!panel.visible && live) {
        post({ type: 'streamStopped', id: live.id });
        stopStream();
      }
    });
    const act = async (action, abort = signal) => {
      assertShellSuccess(
        await client.shell(serial, gesture(action, frame), { signal: abort, quiet: true, timeoutMs: 16000 })
      );
      post({ type: 'sent' });
    };
    async function dispatch(m) {
      if (signal.aborted || playback) return;
      if (m.type === 'action') {
        if (m.action.type !== 'key' && (frame?.width !== m.width || frame?.height !== m.height))
          throw new Error('Размер экрана изменился. Повторите жест.');
        const start = Date.now();
        await act(m.action);
        if (recording && recording.length < 200) {
          recording.push({ ...m.action, delay: recording.length ? Math.max(0, Math.min(10000, start - last)) : 0 });
          last = Date.now();
          macroState();
          if (recording.length === 200) status('Достигнут предел 200 действий. Сохраните запись.');
        }
      } else if (m.type === 'text') {
        let ok = false;
        try {
          ok = await sendText(client, serial, m.value, helper, async () => {
            if (!allowed)
              allowed = await confirm(
                'Вставка Unicode заменит буфер обмена Android на ' +
                  serial +
                  '. Текст может остаться в истории клавиатуры. Разрешить для этого окна пульта?',
                'Разрешить'
              );
            return allowed && !signal.aborted;
          });
          status(ok ? 'Ввод отправлен. Проверьте поле на Android.' : 'Ввод отменён.');
          if (ok) post({ type: 'sent' });
        } finally {
          if (m.manual) post({ type: 'textDone', ok });
        }
      } else if (m.type === 'save' && frame) {
        const snapshot = live || !frame.png ? (await capture(client, serial, signal)).png : frame.png;
        const dest = await vscode.window.showSaveDialog({ defaultUri: defaultFile('android-' + Date.now() + '.png') });
        if (dest) await fs.writeFile(dest.fsPath, snapshot);
      } else if (m.type === 'record') {
        if (!recording) recording = [];
        else if (!recording.length) recording = undefined;
        else {
          const name = await input('Название макроса', 'Макрос ' + new Date().toLocaleString());
          if (!name?.trim()) return;
          const previous = context.globalState.get('studioMacros', []);
          await context.globalState.update(
            'studioMacros',
            [{ name: name.trim(), steps: validateMacro(recording) }, ...previous].slice(0, 100)
          );
          recording = undefined;
          status('Макрос сохранён.');
        }
        macroState();
      } else if (m.type === 'play' && !recording) {
        const choices = context.globalState
          .get('studioMacros', [])
          .map(row => ({ label: row.name, description: row.steps.length + ' действий', row }));
        if (!choices.length) return status('Сначала запишите макрос.');
        const picked = await vscode.window.showQuickPick(choices, { title: 'Макросы этого профиля VS Code' });
        if (!picked) return;
        const steps = validateMacro(picked.row.steps);
        if (
          !(await confirm(
            'Повторить ' +
              steps.length +
              ' действий на ' +
              serial +
              '? Проверьте открытую страницу. Жесты могут изменить данные.',
            'Запустить'
          ))
        )
          return;
        if (signal.aborted) return;
        playback = new AbortController();
        macroState();
        try {
          for (const [i, step] of steps.entries()) {
            status('Шаг ' + (i + 1) + ' из ' + steps.length);
            await delay(step.delay, null, { signal: playback.signal });
            await act(step, playback.signal);
          }
          status('Макрос завершён.');
        } catch (e) {
          if (!playback.signal.aborted) throw e;
          status('Макрос остановлен.');
        } finally {
          playback = undefined;
          macroState();
        }
      }
    }
    panel.webview.onDidReceiveMessage(m => {
      if (m.type === 'ready') return post({ type: 'identity', serial, audio: savedAudio(serial) });
      if (m.type === 'audioMode') return saveAudio(serial, m.id).catch(e => status(e.message, true));
      if (m.type === 'startStream') {
        const task = startStream(m);
        tasks.add(task);
        return task.finally(() => tasks.delete(task));
      }
      if (m.type === 'stopStream' && live?.id === m.id) return stopStream();
      if (m.type === 'frame') return read();
      if (m.type === 'stop') {
        playback?.abort();
        recording = undefined;
        return macroState();
      }
      if (m.type === 'scrcpy' || m.type === 'video')
        return (m.type === 'video' ? video(serial) : scrcpy(serial, false, m.audio)).catch(e =>
          status(e.message, true)
        );
      if (playback || count >= 30) {
        if (m.type === 'text' && m.manual) post({ type: 'textDone', ok: false });
        return status('Дождитесь выполнения команд.', true);
      }
      count++;
      queue = queue
        .then(() => dispatch(m))
        .catch(e => status(e.message, true))
        .finally(() => {
          count--;
        });
    });
  }
  context.subscriptions.push({
    dispose: () => {
      for (const p of players) p.kill();
      for (const p of panels.values()) p.dispose();
    }
  });
  const selected = fn => async () => {
    const serial = await requireDevice();
    if (serial) return fn(serial);
  };
  return {
    remote,
    mirrorAudio: selected(chooseAudio),
    mirror: selected(s => scrcpy(s, true)),
    screenRecord: selected(video)
  };
}
module.exports = { remoteTools, layout };
