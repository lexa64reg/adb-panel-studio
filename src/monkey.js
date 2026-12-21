'use strict';
const { randomBytes, randomInt } = require('node:crypto');
const { quoteShell, assertShellSuccess } = require('./adb');

function monkeyArgs(pkg, mode, opts = {}) {
  if (!/^[\w]+(?:\.[\w]+)*$/.test(pkg) || typeof pkg !== 'string') throw new Error('Проверьте имя пакета.');
  const args = ['monkey', '-p', pkg];
  if (mode === 'launch' || mode === 'tv')
    return [...args, '-c', 'android.intent.category.' + (mode === 'tv' ? 'LEANBACK_LAUNCHER' : 'LAUNCHER'), '1'];
  const { count, throttle, seed } = opts;
  if (
    mode !== 'test' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 10000 ||
    !Number.isInteger(throttle) ||
    throttle < 0 ||
    throttle > 5000 ||
    !Number.isInteger(seed) ||
    seed < 1 ||
    seed > 2147483647
  )
    throw new Error('Проверьте параметры Monkey.');
  return [...args, '-s', String(seed), '--throttle', String(throttle), '-v', String(count)];
}
function outcome(result, requested) {
  const lines = result.text.split(/\r?\n/);
  const events = Number(/Events injected:\s*(\d+)/i.exec(result.text)?.[1]);
  const issues = lines.filter(l =>
    /\/\/\s*(CRASH|NOT RESPONDING)|\bANR\b|Monkey aborted|No activities found|SecurityException|Permission Denial|not found|Error:|Exception in thread|Aborted at event/i.test(
      l
    )
  );
  if (result.code !== 0 && !issues.length) issues.push('Код завершения ' + result.code);
  if (events < requested) issues.push('Отправлено событий меньше запрошенного.');
  if (!Number.isFinite(events) && !issues.length && !/Monkey finished/i.test(result.text))
    issues.push('Нет подтверждения от Monkey.');
  return { events: Number.isFinite(events) ? events : undefined, issues };
}

// A token unique to this run prevents stopping a reused PID or a different shell's Monkey.
function startRun(client, serial, args, progress) {
  const token = randomBytes(16).toString('hex');
  const controller = new AbortController();
  const command = 'export ADB_STUDIO_MONKEY=' + token + '; echo STUDIO_PID=$$; exec ' + args.map(quoteShell).join(' ');
  let prefix = '',
    done = false,
    stopping,
    last = 0,
    events = 0,
    tail = '';
  const task = client
    .rawShell(serial, command, {
      signal: controller.signal,
      allowFailure: true,
      timeoutMs: 0,
      captureLimit: 256 * 1024,
      onChunk(chunk, name) {
        tail = (tail + chunk).slice(-65536);
        if (name !== 'stdout') return;
        if (prefix.length < 512) prefix = (prefix + chunk).slice(0, 512);
        events += (chunk.match(/:Sending/g) || []).length;
        if (events && Date.now() - last > 400) {
          last = Date.now();
          progress.report({ message: 'События · ' + events });
        }
      }
    })
    .finally(() => {
      done = true;
    });
  async function stop() {
    if (done) return true;
    try {
      // A cancellation may arrive while adb is still starting.
      for (let i = 0; i < 10 && !done && !/STUDIO_PID=\d+\s/.test(prefix); i++)
        await new Promise(resolve => setTimeout(resolve, 75));
      const pid = /(?:^|\n)STUDIO_PID=([1-9]\d{0,8})\s/.exec(prefix)?.[1];
      if (done) return true;
      if (!pid) return false;
      const script = `tr '\\000' '\\n' < /proc/${pid}/environ | grep -Fxq 'ADB_STUDIO_MONKEY=${token}' && kill -TERM ${pid}`;
      const answer = await client.rawShell(serial, script, { timeoutMs: 3500, quiet: true, allowFailure: true });
      return done || answer.code === 0;
    } catch {
      return done;
    } finally {
      controller.abort();
    }
  }
  return {
    task,
    stop: () => (stopping ??= stop()),
    get stopping() {
      return stopping;
    },
    get output() {
      return tail;
    }
  };
}

function monkeyTools({ client, state, service, requireDevice, pickApp, input, confirm, showText }) {
  const vscode = require('vscode');
  const active = new Map();
  state.shutdown.push(() => Promise.allSettled([...active.values()].map(run => run.stop())));
  async function monkeyStop() {
    if (!active.size) {
      void vscode.window.showInformationMessage('В этом окне нет активных тестов Monkey.');
      return;
    }
    const devices = [...active.keys()];
    const serial =
      devices.length === 1
        ? devices[0]
        : await vscode.window.showQuickPick(devices, { title: 'Остановить тест Monkey' });
    if (serial) await active.get(serial)?.stop();
  }
  const action = mode => async initial => {
    const serial = await requireDevice();
    if (!serial) return;
    const app = await pickApp(serial, initial);
    if (!app) return;
    const pkg = app.package;
    const opts = {};
    if (mode === 'test') {
      for (const [k, label, min, max, value] of [
        ['count', 'Сколько событий отправить', 1, 10000, 100],
        ['throttle', 'Пауза между событиями, мс', 0, 5000, 300],
        ['seed', 'Seed для повтора теста · пусто для случайного', 1, 2147483647, '']
      ]) {
        const answer = await input(label + ' (' + min + '–' + max + ')', String(value), text =>
          (text === '' && k === 'seed') || (/^\d+$/.test(text) && +text >= min && +text <= max)
            ? undefined
            : 'От ' + min + ' до ' + max
        );
        if (answer === undefined) return;
        opts[k] = answer === '' ? randomInt(1, 2147483648) : Number(answer);
      }
      if (
        !(await confirm(
          `Monkey · ${serial} · ${pkg}\n${opts.count} событий, пауза ${opts.throttle} мс, seed ${opts.seed}.\nСлучайные нажатия могут изменить или удалить данные и затронуть системные окна. Используйте тестовый профиль.`,
          'Начать тест'
        ))
      )
        return;
    }
    const args = monkeyArgs(pkg, mode, opts);
    if (app.userId !== (await service.currentUser(serial)))
      throw new Error('Monkey работает для текущего пользователя Android. Выберите активный профиль.');
    if (active.has(serial)) throw new Error('На устройстве уже запущен тест Monkey.');
    if (mode !== 'test') {
      const result = await client.shell(serial, args, { allowFailure: true });
      const { issues } = outcome(result, 1);
      if (issues.length) throw new Error(issues[0] + ' Проверьте категорию запуска и наличие Monkey на устройстве.');
      assertShellSuccess(result);
      void vscode.window.showInformationMessage('Monkey · команда запуска отправлена · ' + pkg);
      return result;
    }
    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        cancellable: true,
        title: 'Monkey · ' + pkg + ' · ' + serial
      },
      async (progress, cancellation) => {
        if (active.has(serial)) throw new Error('Дождитесь завершения теста Monkey.');
        const run = startRun(client, serial, args, progress);
        active.set(serial, run);
        const reg = cancellation.onCancellationRequested(() => {
          void run.stop();
        });
        try {
          const result = await run.task.catch(e => {
            if (!run.stopping) throw e;
            return { text: run.output, code: null, truncated: run.output.length === 65536 };
          });
          if (run.stopping)
            result.cancelled = (await run.stopping)
              ? 'Остановка запрошена.'
              : 'Остановка на устройстве не подтверждена. Проверьте процесс Monkey.';
          return result;
        } finally {
          reg.dispose();
          active.delete(serial);
        }
      }
    );
    const { events, issues } = outcome(result, opts.count);
    const summary = result.cancelled || (issues.length ? 'Проверьте ошибки Monkey' : 'Тест завершён');
    const report = [
      summary,
      serial + ' · ' + pkg + ' · пользователь ' + app.userId,
      args.join(' '),
      'События · ' + (events ?? 'нет данных') + ' / ' + opts.count,
      ...(result.cancelled ? [] : issues.slice(0, 30)),
      '',
      result.truncated ? 'Конец журнала Monkey (начало обрезано)' : 'Журнал Monkey',
      result.text.replace(/^STUDIO_PID=\d+\s*/, '')
    ];
    return showText('Monkey · ' + pkg, report.join('\n'));
  };
  return { monkeyLaunch: action('launch'), monkeyTv: action('tv'), monkeyTest: action('test'), monkeyStop };
}
module.exports = { monkeyTools, monkeyArgs, outcome, startRun };
