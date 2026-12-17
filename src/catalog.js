'use strict';
const entries = [];
const docs = {
  'Подключение': 'https://developer.android.com/tools/adb',
  'Экран 4K и DPI': 'https://android.googlesource.com/platform/frameworks/base/+/master/services/core/java/com/android/server/wm/WindowManagerShellCommand.java',
  'Приложения и активности': 'https://developer.android.com/tools/adb#pm',
  'Службы и диагностика': 'https://developer.android.com/tools/dumpsys'
};
function add(id, category, title, args, description, extra = {}) {
  entries.push({ id, category, title, args, description: description || 'Вывод зависит от версии Android и прошивки панели.', kind: 'shell', ...extra });
}
function action(id, category, title, command, description) { add(id, category, title, [], description, { kind: 'action', action: command }); }
const param = (key, label, value = '', pattern) => ({ key, label, default: value, pattern });
const pkg = param('package', 'Идентификатор приложения, например com.example.player', '', '^[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)*$');

for (const [id, title, command, description] of [
  ['url', 'Открыть ссылку в браузере панели', 'networkOpenUrl', 'HTTP/HTTPS, включая адреса локальной сети. URL передаётся Android через ACTION_VIEW.'],
  ['browser', 'Выбрать браузер Android для ссылки', 'networkChooseBrowser', 'Предлагает приложения, которые умеют открывать обычные веб-ссылки.'],
  ['url-pc', 'Открыть ссылку в браузере компьютера', 'networkOpenPcUrl', 'Использует браузер компьютера по умолчанию. ADB не требуется.'],
  ['wifi-connect', 'Подключить панель к Wi‑Fi', 'networkWifiConnect', 'Выбор SSID, тип защиты, ввод пароля; при наличии штатного cmd wifi connect-network.'],
  ['wifi-scan', 'Найти Wi‑Fi-сети рядом с панелью', 'networkWifiScan', 'Запрашивает сканирование и показывает последние доступные результаты.'],
  ['wifi-enable', 'Включить или выключить Wi‑Fi', 'networkWifiToggle', 'Переключает Wi‑Fi и проверяет состояние, если ADB сохранился.'],
  ['wifi-info', 'Сведения Wi‑Fi и сохранённые сети', 'networkWifiInfo', 'Состояние, сетевые интерфейсы, адреса и маршруты.'],
  ['wifi-settings', 'Открыть меню Wi‑Fi на панели', 'networkWifiSettings', 'Подходит в том числе для корпоративных и иных сетей, требующих экранных настроек.'],
  ['lan-configure', 'Настроить Ethernet: DHCP или статический IPv4', 'networkLanConfigure', 'IPv4, маска/префикс, шлюз, DNS; прямое применение требует доступа к службе Ethernet.'],
  ['lan-restore', 'Восстановить настройки LAN', 'networkLanRestore', 'Использует снимок, созданный перед прежним изменением этого интерфейса.'],
  ['lan-info', 'Сведения Ethernet: адреса, маршруты, DNS', 'networkLanInfo', 'Состояние интерфейсов, LinkProperties и дамп службы Ethernet.'],
  ['lan-settings', 'Открыть сетевые настройки Ethernet', 'networkLanSettings', 'Открывает страницу Ethernet при поддержке прошивкой либо общее сетевое меню.']
]) action('network-action-' + id, 'Сеть и браузер', title, 'adbPanel.' + command, description);

for (const [id, title, command, description] of [
  ['start', 'Начать диагностику перехода 4K → Full HD', 'resolutionStart', 'Панель должна быть в рабочем 4K. Запускает logcat/dmesg в файлы и снимает исходное состояние, не переключая режим.'],
  ['capture', 'Снять текущее состояние рабочего / проблемного режима', 'resolutionCapture', 'Скриншот, Display/SurfaceFlinger, dmesg, framebuffer, DRM и доступные данные драйвера.'],
  ['compare', 'Сравнить дампы 4K ↔ Full HD', 'resolutionCompare', 'Открывает настоящее сравнение исходных TXT средствами VS Code.'],
  ['finish', 'Завершить запись перехода и сохранить ZIP', 'resolutionFinish', 'Останавливает потоки, создаёт сравнительный отчёт и архив исходных файлов.'],
  ['report', 'Сравнительный отчёт текущей сессии', 'resolutionOpenReport', 'Факты, наблюдения оператора и ограничения; автоматический диагноз причины не ставится.'],
  ['open', 'Открыть сохранённую сессию диагностики', 'resolutionOpenSession', 'Чтение session.json без автоматического выполнения ADB-команд.']
]) action('resolution-' + id, 'Диагностика 4K → Full HD', title, 'adbPanel.' + command, description);
for (const [id, title, args] of [
  ['dmesg', 'Доступный журнал ядра dmesg', ['dmesg']], ['hal', 'Список HAL lshal', ['lshal']],
  ['drm', 'Интерфейсы DRM', ['ls', '-l', '/sys/class/drm']], ['graphics', 'Framebuffer-интерфейсы', ['ls', '-l', '/sys/class/graphics']],
  ['lcd', 'Интерфейсы драйвера LCD', ['ls', '-l', '/sys/class/lcd']], ['fb-mode', 'Режим fb0', ['cat', '/sys/class/graphics/fb0/mode']],
  ['display-mode', 'Режим вывода драйвера', ['cat', '/sys/class/display/mode']]
]) add('resolution-read-' + id, 'Диагностика 4K → Full HD', title, args, 'Только чтение. Отсутствие файла или доступа само по себе не является признаком неисправности.');

for (const [id, title, args, description] of [
  ['adb-version', 'Версия ADB на компьютере', ['version'], 'Показывает версию и путь локального ADB.'],
  ['adb-devices', 'Все устройства и транспорты', ['devices', '-l'], 'USB, TCP и состояние авторизации; эта команда не выбирает панель.'],
  ['adb-mdns', 'Обнаруженные службы беспроводной отладки', ['mdns', 'services'], 'mDNS может быть недоступен в вашей сети или сборке ADB.'],
  ['adb-start-server', 'Запустить ADB-сервер', ['start-server'], 'Запускает локальную службу ADB, если она ещё не работает.']
]) add(id, 'Подключение', title, args, description, { kind: 'host' });
action('connect', 'Подключение', 'Подключить панель по IP', 'adbPanel.connect', 'Ввести IP:порт; для классического TCP-режима нужен включённый adbd TCP.');
action('pair', 'Подключение', 'Сопряжение по коду Android', 'adbPanel.pair', 'Порт сопряжения отличается от порта подключения. Код не сохраняется.');
action('usb-tcp', 'Подключение', 'Включить порт 5555 через USB', 'adbPanel.usbTcp', 'Сначала нужно рабочее USB-подключение. Используйте доверенную локальную сеть.');
action('connection-help', 'Подключение', 'Нет устройства / unauthorized / offline', 'adbPanel.connectionHelp', 'Пошаговая помощь с кабелем, драйвером, авторизацией и сетевым портом.');
add('adb-kill-server', 'Подключение', 'Остановить локальный ADB-сервер', ['kill-server'], 'Отключит все текущие ADB-сеансы этого компьютера.', { kind: 'host', risk: 'destructive' });

for (const [id, title, property] of [
  ['manufacturer', 'Производитель', 'ro.product.manufacturer'], ['model', 'Модель панели', 'ro.product.model'],
  ['device-name', 'Код устройства', 'ro.product.device'], ['platform', 'Платформа / SoC', 'ro.board.platform'],
  ['hardware', 'Аппаратная платформа', 'ro.hardware'], ['android', 'Версия Android', 'ro.build.version.release'],
  ['api', 'Уровень Android API', 'ro.build.version.sdk'], ['security', 'Дата исправлений безопасности', 'ro.build.version.security_patch'],
  ['fingerprint', 'Fingerprint прошивки', 'ro.build.fingerprint'], ['abi', 'CPU ABI для APK', 'ro.product.cpu.abilist'],
  ['build-type', 'Тип сборки user/userdebug/eng', 'ro.build.type'], ['debuggable', 'Признак отладочной сборки', 'ro.debuggable'],
  ['serial', 'Серийный номер Android', 'ro.serialno'], ['boot-ready', 'Завершение загрузки Android', 'sys.boot_completed'],
  ['timezone', 'Часовой пояс', 'persist.sys.timezone']
]) add('info-' + id, 'Информация о панели', title, ['getprop', property], `Системное свойство ${property}. Пустой ответ означает, что оно не задано.`);
for (const [id, title, args] of [
  ['properties', 'Все системные свойства', ['getprop']], ['kernel', 'Версия ядра', ['uname', '-a']],
  ['uptime', 'Время работы', ['uptime']], ['date', 'Текущая дата и время', ['date']],
  ['identity', 'Права ADB shell', ['id']], ['current-user', 'Текущий Android-пользователь', ['am', 'get-current-user']],
  ['users', 'Все Android-пользователи', ['pm', 'list', 'users']]
]) add('info-' + id, 'Информация о панели', title, args);

for (const [id, title, args, description] of [
  ['size', 'Логический размер Android', ['wm', 'size'], 'Physical — базовое значение WindowManager, Override — принудительное. Это не проверка физического HDMI-тайминга.'],
  ['density', 'Базовый и принудительный DPI', ['wm', 'density'], 'При одном разрешении больше DPI означает более крупный интерфейс.'],
  ['display', 'Дисплеи, режимы, частоты, HDR', ['dumpsys', 'display'], 'Ищите supportedModes, activeMode/modeId, DisplayDeviceInfo, density и refreshRate.'],
  ['windows', 'Рабочие области дисплеев', ['dumpsys', 'window', 'displays'], 'Показывает конфигурации WindowManager; поля зависят от Android.'],
  ['surface', 'SurfaceFlinger: композиция и слои', ['dumpsys', 'SurfaceFlinger'], 'Параметры композиции могут отличаться от размеров видеослоя и матрицы.'],
  ['ids', 'Идентификаторы дисплеев', ['cmd', 'display', 'get-displays'], 'На части старых прошивок команды нет. HDMI не обязательно имеет ID 1.'],
  ['wm-help', 'Все команды WindowManager', ['wm', 'help'], 'Список именно этой прошивки; команды из Интернета могут отсутствовать.'],
  ['display-help', 'Все команды DisplayManager', ['cmd', 'display', 'help'], 'На новых Android включает выбор предпочтительного физического режима вывода.'],
  ['rotation', 'Текущий поворот', ['wm', 'user-rotation'], '0/1/2/3 относительно естественной ориентации устройства.'],
  ['brightness', 'Текущая яркость в Settings', ['settings', '--user', '{user}', 'get', 'system', 'screen_brightness'], 'На HDMI яркостью может управлять внешний контроллер.'],
  ['font', 'Масштаб текста', ['settings', '--user', '{user}', 'get', 'system', 'font_scale'], 'Отдельный от wm density масштаб текста.']
]) add('display-' + id, 'Экран 4K и DPI', title, args, description);
action('display-change', 'Экран 4K и DPI', 'Пресеты 4K / Full HD, свой размер и DPI', 'adbPanel.displayChange', 'Создаёт резервный снимок. Тест возвращает старые значения по таймеру на ПК; Apply сохраняет настройки.');
action('display-reset', 'Экран 4K и DPI', 'Сбросить размер и DPI к базовым', 'adbPanel.displayReset', 'Сначала сохраняет текущие параметры. Сбрасывает только size/density дисплея 0.');
action('display-restore', 'Экран 4K и DPI', 'Восстановить снимок экрана', 'adbPanel.displayRestore', 'Восстанавливает прежние size/density для того же транспорта и Android-пользователя.');
add('rotation-lock', 'Экран 4K и DPI', 'Зафиксировать поворот', ['wm', 'user-rotation', 'lock', '{rotation}'], 'Сохраняет поворот относительно естественной ориентации. Доступность зависит от wm help.', { parameters: [param('rotation', 'Поворот: 0, 1, 2 или 3', '1', '^[0-3]$')], risk: 'change' });
add('rotation-free', 'Экран 4K и DPI', 'Разрешить автоматический поворот', ['wm', 'user-rotation', 'free'], 'Приложение или производитель могут ограничивать ориентацию.', { risk: 'change' });
add('brightness-set', 'Экран 4K и DPI', 'Установить яркость через DisplayManager', ['cmd', 'display', 'set-brightness', '{brightness}'], 'Число 0..1. Драйвер панели может не поддерживать управление подсветкой.', { parameters: [param('brightness', 'Яркость от 0 до 1', '0.7', '^(?:0(?:\\.\\d+)?|1(?:\\.0+)?)$')], risk: 'change' });

for (const [id, title, args, description] of [
  ['all', 'Все установленные пакеты пользователя', ['pm', 'list', 'packages', '--user', '{user}'], 'Включая системные и отключённые. Имена пакетов отличаются от названий под иконками.'],
  ['third-party', 'Сторонние приложения', ['pm', 'list', 'packages', '-3', '--user', '{user}']],
  ['system', 'Системные приложения', ['pm', 'list', 'packages', '-s', '--user', '{user}']],
  ['disabled', 'Отключённые приложения', ['pm', 'list', 'packages', '-d', '--user', '{user}']],
  ['paths', 'Пути APK установленных пакетов', ['pm', 'list', 'packages', '-f', '--user', '{user}']],
  ['versions', 'Пакеты с versionCode', ['pm', 'list', 'packages', '--show-versioncode', '--user', '{user}']],
  ['installers', 'Пакеты и их установщики', ['pm', 'list', 'packages', '-i', '--user', '{user}']],
  ['features', 'Аппаратные и программные возможности', ['pm', 'list', 'features']],
  ['libraries', 'Системные библиотеки', ['pm', 'list', 'libraries']],
  ['launcher', 'Обычные launcher-активности', ['cmd', 'package', 'query-activities', '--components', '--user', '{user}', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'], 'Совпадения с launcher Intent, а не все внутренние Activity.'],
  ['tv-launcher', 'TV launcher-активности', ['cmd', 'package', 'query-activities', '--components', '--user', '{user}', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LEANBACK_LAUNCHER']],
  ['foreground', 'Текущие окна и фокус', ['dumpsys', 'window']],
  ['activities', 'Текущие Activity и задачи', ['dumpsys', 'activity', 'activities']]
]) add('apps-' + id, 'Приложения и активности', title, args, description);
for (const [id, title, args, description] of [
  ['dump', 'Информация и версия приложения', ['dumpsys', 'package', '{package}']],
  ['apk', 'Пути base/split APK приложения', ['pm', 'path', '--user', '{user}', '{package}']],
  ['memory', 'Память приложения', ['dumpsys', 'meminfo', '{package}']],
  ['frames', 'Время кадров приложения', ['dumpsys', 'gfxinfo', '{package}', 'framestats']],
  ['services', 'Сервисы приложения', ['dumpsys', 'activity', 'services', '{package}']],
  ['standby', 'Фоновая категория приложения', ['am', 'get-standby-bucket', '{package}']],
  ['stop', 'Остановить приложение', ['am', 'force-stop', '--user', '{user}', '{package}'], 'Останавливает приложение выбранного пользователя.']
]) add('app-' + id, 'Приложения и активности', title, args, description, { parameters: [pkg], risk: id === 'stop' ? 'change' : undefined });
action('install-apk', 'Приложения и активности', 'Установить или обновить APK', 'adbPanel.installApk', 'Выберите один APK или набор split APK одного приложения.');
action('export-apps', 'Приложения и активности', 'Экспорт приложений в CSV / JSON', 'adbPanel.exportApps', 'Полный список выбранного Android-пользователя с APK-путями и состояниями.');

for (const [id, title, args, description] of [
  ['power', 'Питание и wake locks', ['dumpsys', 'power']], ['battery', 'Питание / аккумулятор', ['dumpsys', 'battery']],
  ['dreams', 'Заставки и сон', ['dumpsys', 'dreams']], ['deviceidle', 'Doze и исключения', ['dumpsys', 'deviceidle']],
  ['timeout', 'Тайм-аут выключения экрана', ['settings', '--user', '{user}', 'get', 'system', 'screen_off_timeout']],
  ['stayon', 'Настройка бодрствования при зарядке', ['settings', 'get', 'global', 'stay_on_while_plugged_in']]
]) add('power-' + id, 'Питание и киоск', title, args, description);
add('power-stay-on', 'Питание и киоск', 'Не засыпать при питании от зарядки', ['svc', 'power', 'stayon', 'true'], 'Сохраняет настройку. Действует, если Android видит подключённый зарядный источник.', { risk: 'change' });
add('power-stay-off', 'Питание и киоск', 'Отключить бодрствование при зарядке', ['svc', 'power', 'stayon', 'false'], 'Возвращает обычную обработку тайм-аута экрана.', { risk: 'change' });
add('power-timeout-set', 'Питание и киоск', 'Задать тайм-аут экрана', ['settings', '--user', '{user}', 'put', 'system', 'screen_off_timeout', '{timeout}'], 'Значение в миллисекундах, сохраняется в Settings.', { parameters: [param('timeout', 'Миллисекунды до выключения экрана', '1800000', '^[1-9]\\d{0,9}$')], risk: 'change' });
for (const [id, title, key] of [['wake', 'Разбудить экран', 'KEYCODE_WAKEUP'], ['sleep', 'Усыпить экран', 'KEYCODE_SLEEP'], ['home', 'Нажать HOME', 'KEYCODE_HOME'], ['back', 'Нажать BACK', 'KEYCODE_BACK']]) add('key-' + id, 'Питание и киоск', title, ['input', 'keyevent', key], 'Отправляет событие клавиши устройству.', { risk: 'change' });

for (const [id, title, args] of [
  ['addresses', 'Адреса интерфейсов', ['ip', 'addr']], ['ipv4', 'IPv4-адреса', ['ip', '-4', 'addr']],
  ['route', 'Маршруты IPv4', ['ip', 'route']], ['route6', 'Маршруты IPv6', ['ip', '-6', 'route']],
  ['connectivity', 'Состояние сетевых подключений', ['dumpsys', 'connectivity']], ['wifi', 'Диагностика Wi-Fi', ['dumpsys', 'wifi']],
  ['wifi-status', 'Текущее состояние Wi-Fi', ['cmd', 'wifi', 'status']], ['ethernet', 'Диагностика Ethernet', ['dumpsys', 'ethernet']],
  ['sockets', 'Сетевые сокеты', ['ss', '-tun']], ['proxy', 'Глобальный HTTP-прокси', ['settings', 'get', 'global', 'http_proxy']],
  ['wifi-help', 'Команды Wi-Fi этой прошивки', ['cmd', 'wifi', 'help']]
]) add('network-' + id, 'Wi-Fi, Ethernet и сеть', title, args);
add('network-ping', 'Wi-Fi, Ethernet и сеть', 'Проверить доступность узла с панели', ['ping', '-c', '4', '{host}'], 'Проверяет маршрут и разрешение имени со стороны Android.', { parameters: [param('host', 'Адрес или DNS-имя', '192.168.1.1', '^[A-Za-z0-9_.:-]+$')] });

for (const [id, title, args] of [
  ['cpu', 'Информация о CPU', ['cat', '/proc/cpuinfo']], ['memory', 'Состояние RAM', ['cat', '/proc/meminfo']],
  ['cpu-load', 'Загрузка CPU', ['dumpsys', 'cpuinfo']], ['memory-services', 'Память процессов и служб', ['dumpsys', 'meminfo']],
  ['top', 'Текущая загрузка процессов', ['top', '-b', '-n', '1']], ['processes', 'Все процессы', ['ps', '-A']],
  ['storage', 'Свободное место', ['df', '-h']], ['diskstats', 'Диагностика накопителя', ['dumpsys', 'diskstats']],
  ['thermal', 'Температура и троттлинг', ['dumpsys', 'thermalservice']], ['thermal-zones', 'Каталоги термодатчиков', ['ls', '/sys/class/thermal']]
]) add('hardware-' + id, 'CPU, память и температура', title, args);

for (const [id, title, args] of [
  ['audio', 'Аудиомаршруты и громкость', ['dumpsys', 'audio']], ['flinger', 'AudioFlinger', ['dumpsys', 'media.audio_flinger']],
  ['session', 'Медиасессии', ['dumpsys', 'media_session']], ['codec', 'Видеокодеки', ['dumpsys', 'media.codec']],
  ['hdmi', 'HDMI CEC', ['dumpsys', 'hdmi_control']], ['webview', 'Текущий WebView provider', ['dumpsys', 'webviewupdate']],
  ['webview-packages', 'Установленные пакеты WebView', ['pm', 'list', 'packages', 'webview']]
]) add('media-' + id, 'Звук, видео и WebView', title, args);
for (const [id, title, key] of [['volume-up', 'Громче', 'KEYCODE_VOLUME_UP'], ['volume-down', 'Тише', 'KEYCODE_VOLUME_DOWN'], ['mute', 'Переключить mute', 'KEYCODE_VOLUME_MUTE'], ['play-pause', 'Медиа: play/pause', 'KEYCODE_MEDIA_PLAY_PAUSE']]) add('media-' + id, 'Звук, видео и WebView', title, ['input', 'keyevent', key], 'Может управлять внешним усилителем через HDMI CEC.', { risk: 'change' });

for (const [id, title, args] of [
  ['input', 'Устройства ввода и сенсор', ['dumpsys', 'input']], ['input-devices', 'Входные устройства ядра', ['getevent', '-pl']],
  ['keyboards', 'Установленные клавиатуры', ['ime', 'list', '-s']], ['current-ime', 'Текущая клавиатура', ['settings', '--user', '{user}', 'get', 'secure', 'default_input_method']]
]) add('input-' + id, 'Файлы и ввод', title, args);
add('input-tap', 'Файлы и ввод', 'Нажать в точке экрана', ['input', 'tap', '{x}', '{y}'], 'Координаты относятся к текущей области ввода с учётом ориентации.', { parameters: [param('x', 'Координата X', '100', '^\\d{1,5}$'), param('y', 'Координата Y', '100', '^\\d{1,5}$')], risk: 'change' });
action('screenshot', 'Файлы и ввод', 'Скриншот в PNG', 'adbPanel.screenshot', 'Сохраняет PNG через adb pull без текстового перенаправления.');
action('file-root', 'Файлы и ввод', 'Открыть каталог Android', 'adbPanel.fileRoot', 'Просмотр доступных каталогов без root; контекстное меню позволяет скачать и загрузить файл.');

for (const [id, title, args] of [
  ['services', 'Список служб dumpsys', ['dumpsys', '-l']], ['commands', 'Все сервисы cmd', ['cmd', '-l']],
  ['binders', 'Список Binder-служб', ['service', 'list']], ['toybox', 'Утилиты Android shell', ['toybox', '--long']],
  ['am-help', 'Справка ActivityManager', ['am', 'help']], ['pm-help', 'Справка PackageManager', ['pm', 'help']],
  ['settings-help', 'Справка Settings', ['settings', 'help']], ['appops-help', 'Команды AppOps', ['cmd', 'appops', 'help']],
  ['permissions', 'Группы runtime-разрешений', ['pm', 'list', 'permissions', '-g', '-d']],
  ['system-settings', 'Все настройки System', ['settings', '--user', '{user}', 'list', 'system']],
  ['secure-settings', 'Все настройки Secure', ['settings', '--user', '{user}', 'list', 'secure']],
  ['global-settings', 'Все настройки Global', ['settings', 'list', 'global']],
  ['jobs', 'Фоновые задания', ['dumpsys', 'jobscheduler']], ['device-policy', 'Политики управления устройством', ['dumpsys', 'device_policy']],
  ['log-snapshot', 'Последние 1500 строк logcat', ['logcat', '-d', '-v', 'threadtime', '-t', '1500']],
  ['crash', 'Буфер сбоев приложений', ['logcat', '-d', '-b', 'crash']]
]) add('diagnostics-' + id, 'Службы и диагностика', title, args);
action('logcat', 'Службы и диагностика', 'Logcat в реальном времени', 'adbPanel.logcat', 'Поток журнала выбранной панели. Останавливается отдельной командой.');
action('stop-logcat', 'Службы и диагностика', 'Остановить поток logcat', 'adbPanel.stopLogcat', 'Останавливает клиент журнала без очистки Android-логов.');
action('diagnostics', 'Службы и диагностика', 'Собрать отчёт диагностики', 'adbPanel.diagnostics', 'Свойства, экран, сеть, службы, процессы и логи в выбранную локальную папку.');
action('bugreport', 'Службы и диагностика', 'Сохранить штатный bugreport', 'adbPanel.bugreport', 'Сбор может занимать несколько минут. Отчёт может содержать персональные данные.');
add('reboot', 'Службы и диагностика', 'Перезагрузить панель', ['reboot'], 'Прервёт приложения и ADB-сеанс. Сетевой режим после загрузки может потребовать повторного включения.', { kind: 'device', risk: 'destructive' });

function validateCustomFile(data) {
  if (!data || !Array.isArray(data.commands)) throw new Error('В JSON требуется объект с массивом commands.');
  if (data.commands.length > 500) throw new Error('Допустимо не более 500 собственных команд.');
  const seen = new Set();
  return data.commands.map((item, index) => {
    if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(item.id) || seen.has(item.id)) throw new Error(`Своя команда ${index + 1}: нужен уникальный id из букв, цифр, ._-`);
    seen.add(item.id);
    if (typeof item.title !== 'string' || !item.title.trim()) throw new Error(`Команда ${item.id}: требуется title.`);
    if (!['shell', 'rawShell', 'device', 'host'].includes(item.kind)) throw new Error(`Команда ${item.id}: неизвестный kind.`);
    if (item.kind === 'rawShell') { if (typeof item.command !== 'string' || !item.command.trim()) throw new Error(`Команда ${item.id}: требуется command.`); }
    else if (!Array.isArray(item.args) || !item.args.length || item.args.some(a => typeof a !== 'string')) throw new Error(`Команда ${item.id}: args должен быть непустым массивом строк.`);
    if (item.parameters && (!Array.isArray(item.parameters) || item.parameters.some(p => !p || typeof p.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(p.key) || typeof p.label !== 'string'))) throw new Error(`Команда ${item.id}: некорректные parameters.`);
    for (const p of item.parameters || []) if (p.pattern) { if (typeof p.pattern !== 'string') throw new Error(`Команда ${item.id}: pattern должен быть строкой.`); new RegExp(p.pattern); }
    return { ...item, id: 'custom:' + item.id, category: item.category || 'Мои команды', description: item.description || 'Ваша команда.', custom: true };
  });
}
function interpolateArgs(entry, values) {
  return (entry.args || []).map(arg => arg.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_, key) => {
    if (values[key] === undefined) throw new Error('Не заполнен параметр ' + key);
    return String(values[key]);
  }));
}
module.exports = { entries, docs, validateCustomFile, interpolateArgs };
