'use strict';
const vscode = require('vscode');
const { localeList, withRegion, localeDescription } = require('./locale');
const { assertShellSuccess } = require('./adb');
const { catalogIssue } = require('./catalog-support');

function localeHandlers({ locales, client, context, requireDevice, androidUser, showText, input, validator, confirm, log }) {
  async function settings(serial) {
    for (const action of ['android.settings.LOCALE_SETTINGS', 'android.settings.SETTINGS']) {
      const r = await client.shell(serial, ['am', 'start', '-W', '--user', 'current', '-a', action], { allowFailure: true });
      if (catalogIssue(r)) continue;
      try { assertShellSuccess(r); } catch { continue; }
      if (action === 'android.settings.SETTINGS') vscode.window.showInformationMessage('В настройках устройства выберите «Язык и ввод» или «Система → Языки».');
      return;
    }
    throw new Error('Устройство не открыло меню через ADB. Выберите язык в системных настройках.');
  }
  async function selectList(before) {
    const items = ['ru-RU', 'en-US', 'en-GB', 'kk-KZ', 'de-DE', 'fr-FR', 'es-ES', 'zh-CN'].map(value => ({
      label: localeDescription(value), description: value, value
    }));
    items.unshift({ label: '$(edit) Своя локаль или список языков', description: 'Например, ru-RU,en-US' });
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Язык и регион Android', placeHolder: 'Сейчас ' + before + ' · Выбранный вариант заменит список', matchOnDescription: true
    });
    if (!pick) return;
    if (pick.value) return pick.value;
    const value = await input('Локали в порядке предпочтения, например ru-RU,en-US', before, validator(localeList));
    if (value !== undefined) return localeList(value);
  }
  async function change(mode) {
    const serial = await requireDevice(); if (!serial) return;
    const user = await androidUser(serial);
    const key = 'localeHistory:' + serial + ':' + user;
    const history = context.globalState.get(key, []);
    const choose = async before => {
      let desired;
      if (mode === 'restore') {
        const choices = history.filter(row => row.tags !== before).map(row => ({ label: row.tags, description: new Date(row.at).toLocaleString(), tags: row.tags }));
        if (!choices.length) { vscode.window.showInformationMessage('Для этого устройства и пользователя пока нет других сохранённых локалей.'); return; }
        desired = (await vscode.window.showQuickPick(choices, { title: 'Вернуть язык и регион · ' + serial }))?.tags;
      } else if (mode === 'region') {
        const region = new Intl.Locale(before.split(',')[0]).region;
        const value = await input('Страна основной локали, например RU, KZ, US или GB', region || '', validator(code => withRegion(before, code)));
        if (value !== undefined) desired = withRegion(before, value);
      } else desired = await selectList(before);
      if (!desired || desired === before) return desired;
      const message = 'Устройство ' + serial + ' · пользователь ' + user + '\n' + before + ' → ' + desired +
        '\n' + localeDescription(desired) + '\nПриложения могут перезапуститься. Предыдущий список сохранится в профиле VS Code.';
      if (await confirm(message, 'Применить')) return desired;
    };
    try {
      const result = await locales.change(serial, user, choose, tags => context.globalState.update(key,
        [{ tags, at: Date.now() }, ...history.filter(row => row.tags !== tags)].slice(0, 10)));
      if (!result) return;
      log('Локали · ' + serial + ' · ' + result.before + ' → ' + (result.current || 'нет ответа'));
      if (result.state === 'unverified') vscode.window.showWarningMessage('Android принял запрос, но смена языка не подтверждена. Проверьте конфигурацию устройства.');
      else vscode.window.showInformationMessage((result.state === 'verified' ? 'Проверены новые локали Android · ' : 'Уже установлено · ') + result.current);
      return result;
    } catch (error) {
      if (!['ACCESS', 'UNAVAILABLE', 'USER'].includes(error.code) && !/permission denied|read-only file system/i.test(error.message)) throw error;
      if (await vscode.window.showWarningMessage(error.message, 'Открыть настройки языка')) return settings(serial);
    }
  }
  return {
    localeInfo: async () => {
      const serial = await requireDevice(); if (!serial) return;
      const user = await androidUser(serial);
      return showText('Язык, регион и время · ' + serial, await locales.info(serial, user));
    },
    localeSettings: async () => { const serial = await requireDevice(); if (serial) return settings(serial); },
    localeChange: () => change('list'),
    localeRegion: () => change('region'),
    localeRestore: () => change('restore')
  };
}
module.exports = { localeHandlers };
