'use strict';
const { assertShellSuccess, quoteShell, CancelledError } = require('./adb');
const { parseDisplay, normalizeSnapshot, validateSize, validateDensity, parsePackages, parseActivities, remotePath, parseDirectory } = require('./parsers');

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new CancelledError()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
class PanelService {
  constructor(client, store) { this.client = client; this.store = store; this.displayBusy = new Set(); }
  async currentUser(serial) {
    const response = await this.client.shell(serial, ['am', 'get-current-user']);
    if (!/^\d+$/.test(response.stdout.trim())) throw new Error('Не удалось определить Android-пользователя.');
    return +response.stdout.trim();
  }
  async displayState(serial) {
    const [size, density, user] = await Promise.all([
      this.client.shell(serial, ['wm', 'size']), this.client.shell(serial, ['wm', 'density']), this.currentUser(serial)
    ]);
    return { schemaVersion: 1, savedAt: new Date().toISOString(), serial, userId: user, displayId: 0, ...parseDisplay(size.stdout, density.stdout) };
  }
  async assertSnapshot(serial, snapshot) {
    snapshot = normalizeSnapshot(snapshot);
    for (const key of ['schemaVersion', 'serial', 'userId', 'displayId', 'physicalSize', 'physicalDensity', 'overrideSize', 'overrideDensity']) {
      if (!Object.prototype.hasOwnProperty.call(snapshot, key)) throw new Error('Некорректный снимок: отсутствует ' + key);
    }
    if (snapshot.schemaVersion !== 1 || snapshot.displayId !== 0 || snapshot.serial !== serial) throw new Error('Этот снимок относится к другому устройству/транспорту.');
    if (snapshot.userId !== await this.currentUser(serial)) throw new Error('Android-пользователь изменился. Верните пользователя снимка перед восстановлением DPI.');
    validateSize(snapshot.physicalSize); validateDensity(snapshot.physicalDensity);
    if (snapshot.overrideSize !== null) validateSize(snapshot.overrideSize);
    if (snapshot.overrideDensity !== null) validateDensity(snapshot.overrideDensity);
    return snapshot;
  }
  async verifyDisplay(serial, size, density) {
    const actual = await this.displayState(serial);
    if (size && (actual.overrideSize || actual.physicalSize) !== (size === 'reset' ? actual.physicalSize : size)) throw new Error('Android не применил запрошенный размер экрана.');
    if (density && +(actual.overrideDensity || actual.physicalDensity) !== +(density === 'reset' ? actual.physicalDensity : density)) throw new Error('Android не применил запрошенный DPI.');
    return actual;
  }
  async restoreState(serial, snapshot) {
    snapshot = await this.assertSnapshot(serial, snapshot);
    const size = snapshot.overrideSize || 'reset', density = snapshot.overrideDensity || 'reset';
    const errors = [];
    for (const [key, value] of [['size', size], ['density', density]]) {
      try { assertShellSuccess(await this.client.shell(serial, ['wm', key, String(value)])); } catch (error) { errors.push(error.message); }
    }
    if (errors.length) throw new Error(errors.join('\n'));
    return this.verifyDisplay(serial, size, density);
  }
  async restore(serial, snapshot) {
    if (this.displayBusy.has(serial)) throw new Error('Уже выполняется изменение/тест экрана этого устройства.');
    this.displayBusy.add(serial);
    try { return await this.restoreState(serial, snapshot); } finally { this.displayBusy.delete(serial); }
  }
  async changeDisplay(serial, options) {
    const size = options.reset ? 'reset' : validateSize(options.size);
    const density = options.reset ? 'reset' : validateDensity(options.density);
    if (!size && !density) throw new Error('Укажите размер и/или DPI.');
    if (options.seconds !== undefined && (!Number.isFinite(options.seconds) || options.seconds < 0.01 || options.seconds > 600)) throw new Error('Недопустимая длительность теста.');
    if (this.displayBusy.has(serial)) throw new Error('Уже выполняется изменение/тест экрана этого устройства.');
    this.displayBusy.add(serial);
    let snapshot, snapshotPath, restoreRequired = false, mutated = false;
    try {
      snapshot = await this.displayState(serial);
      snapshotPath = await this.store.save(snapshot);
      if (options.seconds) await this.store.setPending({ snapshotPath, snapshot, dueAt: new Date(Date.now() + options.seconds * 1000).toISOString() });
      await this.assertSnapshot(serial, snapshot);
      if (options.signal?.aborted) throw new CancelledError();
      restoreRequired = true;
      for (const [key, value] of [['size', size], ['density', density]]) {
        if (value) {
          mutated = true;
          assertShellSuccess(await this.client.shell(serial, ['wm', key, String(value)], { signal: options.signal }));
        }
      }
      const applied = await this.verifyDisplay(serial, size, density);
      options.onApplied?.({ applied, snapshotPath });
      if (options.seconds) await wait(options.seconds * 1000, options.signal);
      else restoreRequired = false;
      return { applied, snapshotPath, temporary: !!options.seconds };
    } finally {
      try {
        if (restoreRequired && mutated) {
          try {
            await this.restoreState(serial, snapshot);
            await this.store.clearPending(snapshotPath);
            options.onRestored?.();
          } catch (error) {
            await this.store.setPending({ snapshotPath, snapshot, error: error.message });
            throw new Error(`Не удалось вернуть параметры. Снимок сохранён: ${snapshotPath}. Используйте «Восстановить экран» после подключения. ${error.message}`);
          }
        } else if (options.seconds && snapshotPath) await this.store.clearPending(snapshotPath);
      } finally { this.displayBusy.delete(serial); }
    }
  }
  async apps(serial, userId) {
    const [all, system, disabled] = await Promise.all([
      this.client.shell(serial, ['pm', 'list', 'packages', '-f', '--user', String(userId)]),
      this.client.shell(serial, ['pm', 'list', 'packages', '-s', '--user', String(userId)]),
      this.client.shell(serial, ['pm', 'list', 'packages', '-d', '--user', String(userId)])
    ]);
    for (const r of [all, system, disabled]) assertShellSuccess(r);
    const systemSet = new Set(parsePackages(system.stdout).map(p => p.package));
    const disabledSet = new Set(parsePackages(disabled.stdout).map(p => p.package));
    return parsePackages(all.stdout).map(p => ({ ...p, serial, userId, system: systemSet.has(p.package), disabled: disabledSet.has(p.package) })).sort((a, b) => a.package.localeCompare(b.package));
  }
  async activities(serial, userId, packageName) {
    const found = [];
    for (const category of ['LAUNCHER', 'LEANBACK_LAUNCHER']) {
      const args = ['cmd', 'package', 'query-activities', '--components', '--user', String(userId), '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.' + category];
      if (packageName) args.push('-p', packageName);
      const result = await this.client.shell(serial, args, { allowFailure: true });
      for (const component of parseActivities(result.stdout, packageName)) found.push({ component, category });
    }
    return found.filter((item, index, list) => list.findIndex(x => x.component === item.component) === index);
  }
  async launch(serial, userId, packageName, component) {
    if (!component) {
      const activities = await this.activities(serial, userId, packageName);
      component = activities[0]?.component;
      if (!component) throw new Error('Launcher-активность не найдена. Выберите запуск по точному компоненту.');
    }
    if (!/^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(component)) throw new Error('Компонент: com.example.app/.MainActivity');
    return assertShellSuccess(await this.client.shell(serial, ['am', 'start', '-W', '--user', String(userId), '-n', component]));
  }
  async directory(serial, input) {
    const directory = remotePath(input);
    const script = `base=${quoteShell(directory)}; [ -d "$base" ] && [ -r "$base" ] || { echo 'Каталог недоступен' >&2; exit 1; }; for f in "$base"/* "$base"/.[!.]* "$base"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; if [ -d "$f" ]; then printf 'd\\0%s\\0' "$f"; else printf 'f\\0%s\\0' "$f"; fi; done`;
    const result = await this.client.rawShell(serial, script);
    if (result.truncated) throw new Error('Каталог слишком большой. Откройте его подкаталог.');
    return parseDirectory(result.stdout);
  }
}
module.exports = { PanelService, wait };
