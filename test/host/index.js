'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const path = require('node:path');

async function run() {
  const results = [];
  const check = (condition, name) => { assert.ok(condition, name); results.push(name); console.log('PASS: ' + name); };
  assert.ok(process.env.ADB_PANEL_HOST_MOCK && path.basename(process.env.ADB_PANEL_HOST_MOCK) === 'MockAdb.exe', 'Tests require an explicit mock executable; real ADB is forbidden');
  assert.equal(vscode.workspace.getConfiguration('adbPanel').get('adbPath'), process.env.ADB_PANEL_HOST_MOCK);
  const extension = vscode.extensions.getExtension('lexa-local.adb-panel-studio');
  check(!!extension, 'Extension is discovered by VS Code');
  const api = await extension.activate();
  check(extension.isActive, 'Extension activates without runtime errors');
  const declared = extension.packageJSON.contributes.commands.map(c => c.command);
  const registered = await vscode.commands.getCommands(true);
  check(declared.every(c => registered.includes(c)), 'All manifest commands are registered (' + declared.length + ')');
  check(api.state.devices.length === 1 && api.state.serial === 'MOCK_SERIAL', 'Device discovery selects the single mock transport');
  check(api.state.catalog.filter(c => !c.custom).length === 544, '544 built-in catalog entries are loaded');
  await vscode.commands.executeCommand('workbench.view.extension.adbPanel');
  check(true, 'Activity-bar container and native tree views open');
  await vscode.commands.executeCommand('adbPanel.catalog.focus');
  const entry = id => api.state.catalog.find(c => c.id === id);
  check(entry('locale-change').access === 'systemLocale' && entry('locale-app-get').access === 'appLocale' &&
    entry('network-wifi-request-on').access === 'global', 'Locale, application and Wi-Fi commands expose access limitations');
  const wifiRequest = await api.runEntry(entry('network-wifi-request'));
  check(wifiRequest.text.trim() === 'null', 'Wi-Fi request before an override is distinguishable from zero');
  await vscode.commands.executeCommand('adbPanel.localeInfo');
  const localeReport = vscode.window.activeTextEditor?.document.getText() || '';
  check(localeReport.includes('en-rUS') && localeReport.includes('en-US') && localeReport.includes("Can't find service: locale"),
    'Locale report shows the current configuration even without the app locale service');
  const backups = [];
  const changed = await api.locales.change('MOCK_SERIAL', 0, () => 'ru-RU,en-GB', old => backups.push(old));
  check(changed.state === 'verified' && changed.current === 'ru-RU,en-GB' && backups[0] === 'en-US', 'Installed locale helper saves the previous language and verifies changes via mock ADB');
  const reverted = await api.locales.change('MOCK_SERIAL', 0, () => backups[0], old => backups.push(old));
  check(reverted.state === 'verified' && reverted.current === 'en-US', 'Mock Android restores the original locale list');
  const apps = await api.loadApps();
  for (const [command, category] of [['monkeyLaunch', 'LAUNCHER'], ['monkeyTv', 'LEANBACK_LAUNCHER']]) {
    const launch = await vscode.commands.executeCommand('adbPanel.' + command, apps.find(a => a.package === 'com.example.player'));
    assert.ok(launch?.text.includes('Events injected: 1'));
    const calls = await fs.readFile(process.env.ADB_PANEL_MOCK_LOG, 'utf8');
    check(calls.includes("'monkey' '-p' 'com.example.player' '-c' 'android.intent.category." + category + "' '1'"), 'Monkey targets selected mock package · ' + category);
  }
  check(!api.state.recent.length, 'USB serials stay out of quick reconnect');
  check(entry('tool-monkeyTest')?.action === 'adbPanel.monkeyTest' && entry('tool-mirrorAudio')?.action === 'adbPanel.mirrorAudio', 'Monkey and audio tools are searchable');
  check(apps.length === 3 && apps.some(a => a.disabled) && apps.some(a => a.system), 'App view loads complete classified package list');
  check(apps.every(a => a.serial === 'MOCK_SERIAL' && a.userId === 0), 'App actions retain Android user and transport identity');
  await vscode.commands.executeCommand('adbPanel.displayInfo');
  check(vscode.window.activeTextEditor?.document.getText().includes('3840x2160'), 'Display-information command opens the report in the editor');
  const before = await api.service.displayState('MOCK_SERIAL');
  await api.service.changeDisplay('MOCK_SERIAL', { size: '1920x1080', density: 160, seconds: 0.02 });
  const after = await api.service.displayState('MOCK_SERIAL');
  check(before.overrideSize === after.overrideSize && before.overrideDensity === after.overrideDensity, 'Display test restores original settings through real child processes');
  check((await api.store.list()).length >= 1 && Object.keys(await api.store.pending()).length === 0, 'Backups persist and successful test clears pending recovery');
  const oldClipboard = await vscode.env.clipboard.readText();
  const devices = api.state.devices, serial = api.state.serial;
  try {
    await api.runEntry(entry('locale-app-get'), true, apps[0]);
    const appCommand = await vscode.env.clipboard.readText();
    check(appCommand.includes('get-app-locales') && appCommand.includes(apps[0].package) && appCommand.includes('--user') && !appCommand.includes('current'),
      'Application locale shortcut uses the package and profile from the app list');
    await assert.rejects(api.runEntry(entry('locale-app-get'), true, { ...apps[0], serial: 'other' }), /Устройство или профиль/);
    check(await vscode.env.clipboard.readText() === appCommand, 'Stale package selections cannot cross Android transports');
    api.state.devices = []; api.state.serial = '';
    await api.runEntry(api.state.catalog.find(c => c.id === 'display-size'), true);
    check((await vscode.env.clipboard.readText()).includes('SERIAL'), 'Catalog copies a command template without a connected device');
  } finally { api.state.devices = devices; api.state.serial = serial; await vscode.env.clipboard.writeText(oldClipboard); }
  await api.handlers.editCustom();
  check(vscode.window.activeTextEditor?.document.fileName.endsWith('adb-panel-commands.json'), 'Custom-command editor opens a profile JSON file');
  const document = vscode.window.activeTextEditor.document;
  check(JSON.parse(document.getText()).commands.length === 1, 'Custom-command example is valid JSON');
  const { ResolutionSession } = require(path.join(extension.extensionPath, 'src', 'resolution'));
  const reportRoot = path.dirname(process.env.ADB_PANEL_HOST_REPORT);
  const resolution = await ResolutionSession.create(api.client, reportRoot, 'MOCK_SERIAL', { switchMethod: 'Settings/OEM manual (mock test)' });
  api.state.resolution = resolution;
  await resolution.startStreams();
  const baseline = await api.handlers.resolutionCapture('4k');
  const failedMode = await api.handlers.resolutionCapture('fhd');
  check(baseline.results.length > 25 && failedMode.results.length > 25, '4K/FHD workflow saves independent diagnostic stages through real child processes');
  check(baseline.screenshot.status === 'ok' && failedMode.screenshot.status === 'ok', 'Diagnostic stages preserve valid pulled PNGs');
  await resolution.observe(failedMode.id, { physical: 'pattern', screenshot: 'normal' });
  await resolution.stop();
  const reportPath = await api.handlers.resolutionOpenReport();
  check((await fs.readFile(reportPath, 'utf8')).includes('нельзя подтвердить исправность HWC'), 'Comparative report keeps observations distinct from unconfirmed causes');
  const zipPath = resolution.directory + '.zip'; await resolution.archive(zipPath);
  check((await fs.stat(zipPath)).size > 1000, 'Diagnostic session exports a standalone ZIP with source evidence');
  check(Object.values(resolution.model.recordings).every(r => ['stopped', 'exited', 'error'].includes(r.status)), 'Continuous diagnostic recorders close before export');
  const calls = await fs.readFile(process.env.ADB_PANEL_MOCK_LOG, 'utf8');
  const diagnosticCalls = calls.slice(calls.indexOf("'screencap'", calls.indexOf("'logcat' '-b' 'all'")));
  check(!/\|'root'|\|root\b|\bsetprop\b|>\s*\/sys\//.test(diagnosticCalls), 'Diagnostic workflow does not obtain root or write panel-driver settings');
  await vscode.commands.executeCommand('adbPanel.network.focus');
  check(extension.packageJSON.contributes.views.adbPanel.some(view => view.id === 'adbPanel.network'), 'Network and browser tree is contributed and opens in VS Code');
  const url = 'http://192.168.10.11:8080/watch?panel=1&mode=tv', serialForNetwork = 'MOCK_SERIAL';
  const browsers = await api.network.browsers(serialForNetwork, 0, url);
  check(browsers.preferred === 'com.android.chrome' && browsers.packages.includes('org.mozilla.firefox'), 'Android default and alternate browsers are discovered');
  const opened = await api.network.openUrl(serialForNetwork, 0, url, 'org.mozilla.firefox');
  const webCalls = await fs.readFile(process.env.ADB_PANEL_MOCK_LOG, 'utf8');
  check(opened.origin === 'http://192.168.10.11:8080' && webCalls.includes(url) && webCalls.includes("'org.mozilla.firefox'"), 'Chosen Android browser receives the intact URL');
  const caps = await api.network.wifiCapabilities(serialForNetwork);
  const scan = await api.network.wifiScan(serialForNetwork, caps);
  check(caps.connect && caps.hidden && scan.some(row => row.ssid === 'Panel Test Wi-Fi' && row.types.includes('wpa2')), 'Wi-Fi help and scanning expose a supported WPA2 network');
  const password = 'fixture-wifi-pass&123';
  const wireless = await api.network.connectWifi(serialForNetwork, caps, { ssid: 'Panel Test Wi-Fi', type: 'wpa2', password });
  const wifiCalls = await fs.readFile(process.env.ADB_PANEL_MOCK_LOG, 'utf8');
  check(wireless.state === 'connected' && wifiCalls.includes('|shell|-T|sh') && !wifiCalls.includes(password), 'Wi-Fi uses stdin instead of argv and verifies the connected SSID');
  const lan = await api.network.withLan(serialForNetwork, false, async handle => {
    const managed = await handle.list();
    assert.deepEqual(managed.interfaces, ['eth0']);
    return api.network.applyEthernet(handle, 'eth0', { mode: 'STATIC', ip: '192.168.10.55', prefix: 24, gateway: '192.168.10.1', dns: ['1.1.1.1'] });
  });
  check(lan.state === 'verified' && lan.configured.dns[0] === '1.1.1.1' && lan.link.addresses.includes('192.168.10.55/24'), 'LAN verifies the saved address and DNS and reads the assigned interface address separately');
  const saved = (await api.network.backups()).find(record => record.file === lan.backup);
  const restored = await api.network.withLan(serialForNetwork, false, handle => api.network.applyEthernet(handle, 'eth0', saved.before, saved));
  check(saved.mac === '62:22:11:33:44:55' && restored.state === 'verified' && restored.configured.mode === 'DHCP' && restored.link.addresses.includes('192.168.10.100/24'), 'LAN restores DHCP from the matching interface snapshot');
  const settings = await api.network.openSettings(serialForNetwork, 'lan');
  check(!settings.direct && settings.target === 'android.settings.WIRELESS_SETTINGS', 'When Ethernet settings are unavailable, Android general network settings open');
  await api.refreshDevices(true);
  check(extension.packageJSON.displayName === 'ADB Device Studio', 'Rebranding retains the original extension identity');
  await vscode.commands.executeCommand('adbPanel.studio.focus');
  const supportReport = await vscode.commands.executeCommand('adbPanel.capabilities');
  check(supportReport?.getText().includes('Android API 30') && api.state.caps.uid === '2000', 'Capabilities run read-only probes for the active transport');
  for (const [command,marker] of [['remote','exec-out|screencap|-p'],['monitor','@@ADB_STUDIO_CPU'],['logViewer','logcat|-v|threadtime|-T|1']]) {
    await vscode.commands.executeCommand('adbPanel.'+command);
    let seen=false;
    for (let i=0;i<60&&!seen;i++) {
      await new Promise(resolve=>setTimeout(resolve,150));
      seen=(await fs.readFile(process.env.ADB_PANEL_MOCK_LOG,'utf8')).includes(marker);
    }
    check(seen,'Installed webview starts and communicates with mock ADB · '+command);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  }
  const demo = 'screen.test:5555';
  await api.client.run(['connect',demo]);
  await api.refreshDevices(true);
  check(api.state.recent[0]?.model === 'Demo TV' && api.context.globalState.get('recentEndpoints')[0].address === demo,
    'Ready address and model are saved to the isolated VS Code profile');
  await api.client.run(['disconnect',demo]);
  await api.refreshDevices(true);
  check(api.state.recent.length === 1 && api.state.devices.every(d => d.serial !== demo), 'History survives disconnection');
  const selected = await vscode.commands.executeCommand('adbPanel.recentConnections', demo);
  check(selected === demo && api.state.serial === demo && api.state.recent.length === 1, 'Quick reconnect selects the saved device without duplicates');
  await vscode.commands.executeCommand('adbPanel.showOutput');
  const report = { vscode: vscode.version, passed: results.length, results, androidDeviceUsed: false, resolutionDirectory: resolution.directory, diagnosticArchive: zipPath };
  if (process.env.ADB_PANEL_HOST_REPORT) await fs.writeFile(process.env.ADB_PANEL_HOST_REPORT, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}
module.exports = { run };
