'use strict';
const { keys } = require('./remote');
const groups = [
  [
    'control',
    'Пульт и трансляция',
    'device-mobile',
    [
      ['remote', 'Пульт · встроенный scrcpy и кадры ADB', 'device-mobile'],
      ['mirrorAudio', 'scrcpy · выбрать звук устройства', 'unmute'],
      ['mirror', 'scrcpy · отдельное окно и запись', 'device-camera-video'],
      ['recentConnections', 'Недавние подключения', 'history'],
      ['screenRecord', 'Записать видео MP4 через ADB', 'record'],
      ['capabilities', 'Проверить поддержку команд', 'verified']
    ]
  ],
  [
    'monkey',
    'Monkey · запуск и тестирование',
    'beaker',
    [
      ['monkeyLaunch', 'Monkey · запустить приложение', 'play'],
      ['monkeyTv', 'Monkey · запустить на Android TV', 'device-desktop'],
      ['monkeyTest', 'Monkey · тест приложения', 'beaker'],
      ['monkeyStop', 'Monkey · остановить тест', 'debug-stop']
    ]
  ],
  [
    'observe',
    'Мониторинг и журнал',
    'pulse',
    [
      ['monitor', 'Монитор ресурсов и графики', 'graph-line'],
      ['logViewer', 'Logcat · фильтры, ошибки и запись', 'output'],
      ['trace', 'Записать системную трассу Perfetto', 'watch'],
      ['connectionReport', 'Проверить подключение и сервер ADB', 'plug']
    ]
  ],
  [
    'appsPlus',
    'Программы и разрешения',
    'package',
    [
      ['apkExport', 'Скачать APK и все части Split APK', 'cloud-download'],
      ['packagesBulk', 'Включить или отключить приложения', 'checklist'],
      ['appPermission', 'Разрешения и операции приложения', 'shield'],
      ['homePicker', 'Выбрать домашнее приложение', 'home']
    ]
  ],
  [
    'profiles',
    'Профили устройств',
    'settings',
    [
      ['snapshot', 'Сохранить профиль в JSON', 'save'],
      ['compareProfiles', 'Сравнить два профиля', 'diff'],
      ['applyProfile', 'Выборочно применить профиль', 'history'],
      ['deviceNames', 'Имена, группы и заметки', 'tag']
    ]
  ],
  [
    'batch',
    'Сценарии и группы',
    'layers',
    [
      ['buildPlan', 'Собрать сценарий', 'add'],
      ['editPlan', 'Открыть и изменить сценарий', 'edit'],
      ['runPlan', 'Выполнить сценарий', 'run-all'],
      ['batchCommand', 'Команда для нескольких устройств', 'terminal'],
      ['batchApk', 'Установить APK на устройства', 'package'],
      ['batchProfile', 'Применить профиль к группе', 'layers'],
      ['compareApps', 'Сравнить версии приложений', 'diff']
    ]
  ],
  [
    'storage',
    'Файлы и накопители',
    'folder',
    [
      ['fileSearch', 'Найти файлы на устройстве', 'search'],
      ['fileSync', 'Сравнить и синхронизировать папки', 'sync'],
      ['fileTools', 'Операции с файлом или каталогом', 'files'],
      ['fileUploadFolder', 'Загрузить папку', 'cloud-upload']
    ]
  ]
];
const params = {
  package: ['Имя пакета', '', '[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)*'],
  perm: ['Разрешение Android', 'android.permission.CAMERA', '[\\w.]+'],
  level: ['Процент от 0 до 100', '50', '(?:[0-9]|[1-9][0-9]|100)'],
  scale: ['Коэффициент от 0 до 2', '1', '(?:[01](?:\\.\\d{1,2})?|2(?:\\.0+)?)'],
  font: ['Масштаб от 0.7 до 2', '1', '(?:0\\.[789]\\d?|1(?:\\.\\d{1,2})?|2(?:\\.0+)?)'],
  display: ['ID дисплея', '0', '\\d{1,5}'],
  width: ['Ширина', '1920', '[1-9]\\d{2,4}'],
  height: ['Высота', '1080', '[1-9]\\d{2,4}'],
  hz: ['Частота, Гц', '60', '[1-9]\\d{0,2}(?:\\.\\d{1,3})?'],
  volume: ['Уровень в пределах шкалы канала', '5', '\\d{1,3}'],
  port: ['Порт устройства', '8080', '[1-9]\\d{0,4}'],
  pc: ['Порт на компьютере', '8080', '[1-9]\\d{0,4}'],
  iface: ['Интерфейс', 'wlan0', '[a-zA-Z0-9][\\w.-]{0,62}'],
  host: ['Адрес назначения', '1.1.1.1', '[A-Za-z0-9:][A-Za-z0-9_:.\\-]*'],
  proxy: ['Прокси без учётных данных, хост:порт', '', '[a-zA-Z0-9][\\w.\\-]*:[1-9]\\d{0,4}'],
  cec: ['Логический адрес HDMI-CEC', '0', '(?:[0-9]|1[0-4])'],
  ime: ['ID метода ввода', '', '[\\w.]+/[\\w.$]+'],
  runner: ['Пакет тестов и Runner', '', '[\\w.]+/[\\w.$]+'],
  pid: ['PID', '', '[1-9]\\d{0,8}']
};
function extend(entries) {
  function row(category, title, command, options = {}) {
    const args = command.split(' ');
    const parameters = [...new Set([...command.matchAll(/\{(\w+)\}/g)].map(m => m[1]))]
      .filter(k => k !== 'user')
      .map(key => {
        const [label, value, pattern] = params[key];
        return { key, label, default: value, pattern: '^' + pattern + '$' };
      });
    const kind = options.kind || 'shell';
    const id = 'studio-' + kind + '-' + command.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/-+$/, '');
    if (entries.some(e => e.id === id)) throw new Error('Повтор команды ' + id);
    entries.push({
      id,
      category,
      title,
      kind,
      args,
      parameters,
      description: options.description || title + '. Доступность зависит от версии Android и прав ADB shell.',
      ...options
    });
  }
  const examples = {
    monkeyLaunch: 'adb -s SERIAL shell monkey -p PACKAGE -c android.intent.category.LAUNCHER 1',
    monkeyTv: 'adb -s SERIAL shell monkey -p PACKAGE -c android.intent.category.LEANBACK_LAUNCHER 1',
    monkeyTest: 'adb -s SERIAL shell monkey -p PACKAGE -s SEED --throttle MS -v COUNT'
  };
  for (const [, category, , actions] of groups)
    for (const [action, title] of actions) {
      entries.push({
        id: 'tool-' + action,
        kind: 'action',
        category,
        title,
        args: [],
        action: 'adbPanel.' + action,
        ...(examples[action] ? { syntax: examples[action], access: 'firmware' } : {}),
        description: title + '. Открывает инструмент ADB Device Studio.'
      });
    }
  const commands = (category, text, settings = {}) => {
    for (const line of text.trim().split('\n')) {
      const [cmd, title, description] = line.trim().split('|');
      row(category, title, cmd, { ...settings, ...(description ? { description } : {}) });
    }
  };
  const write = { risk: 'change', access: 'write' },
    danger = { risk: 'destructive', access: 'restricted' };
  const hw = 'Датчики, USB и связь',
    power = 'Аккумулятор и энергосбережение',
    net = 'Маршруты, VPN и DNS';
  const display = 'Видеорежимы и интерфейс',
    pkg = 'Пакеты и права',
    media = 'Громкость, аудио и HDMI',
    tools = 'Разработка и отладка';
  commands(
    'Подключение',
    `server-status|Параметры локального сервера ADB
host-features|Возможности ADB на компьютере
mdns check|Проверить поддержку mDNS`,
    { kind: 'host' }
  );
  commands(
    'Подключение',
    `get-state|Состояние транспорта
get-serialno|Серийный идентификатор ADB
get-devpath|Путь к USB-устройству
features|Общие возможности клиента и устройства
forward --list|Пробросы портов с компьютера
reverse --list|Обратные пробросы портов`,
    { kind: 'device' }
  );
  commands(
    'Подключение',
    `forward --no-rebind tcp:{pc} tcp:{port}|Открыть порт Android на компьютере
reverse --no-rebind tcp:{port} tcp:{pc}|Открыть сервер компьютера на Android|Обращайтесь к localhost на устройстве. Порт будет доступен приложениям Android.
forward --remove tcp:{pc}|Закрыть выбранный прямой проброс
reverse --remove tcp:{port}|Закрыть выбранный обратный проброс`,
    { kind: 'device', risk: 'change' }
  );
  commands(
    power,
    `dumpsys batterystats|Расход энергии и время работы
dumpsys batterystats --charged {package}|Энергопотребление приложения после зарядки
dumpsys batterystats --history|История заряда и пробуждений
dumpsys deviceidle whitelist|Исключения режима Doze
dumpsys deviceidle get deep|Состояние глубокого сна Doze
dumpsys deviceidle get light|Состояние лёгкого сна Doze
dumpsys batteryproperties|Свойства аккумулятора
dumpsys powerstats|Аппаратная статистика питания
settings get global low_power|Режим экономии энергии
settings get global low_power_trigger_level|Порог энергосбережения
settings get global adaptive_battery_management_enabled|Адаптивная батарея
am get-inactive --user {user} {package}|Неактивность приложения
cmd power help|Возможности управления питанием`
  );
  for (const field of [
    'capacity',
    'voltage_now',
    'current_now',
    'temp',
    'health',
    'status',
    'cycle_count',
    'charge_full',
    'charge_full_design',
    'technology',
    'charge_counter'
  ]) {
    const labels = [
      'Заряд',
      'Напряжение',
      'Ток',
      'Температура',
      'Состояние',
      'Зарядка',
      'Число циклов',
      'Полная ёмкость',
      'Заводская ёмкость',
      'Тип аккумулятора',
      'Счётчик заряда'
    ];
    row(
      power,
      labels[
        [
          'capacity',
          'voltage_now',
          'current_now',
          'temp',
          'health',
          'status',
          'cycle_count',
          'charge_full',
          'charge_full_design',
          'technology',
          'charge_counter'
        ].indexOf(field)
      ] + ' · sysfs',
      'cat /sys/class/power_supply/battery/' + field,
      { access: 'restricted', description: 'Сырое значение ядра. Единицы и доступность зависят от драйвера.' }
    );
  }
  commands(
    power,
    `dumpsys battery unplug|Имитировать отключение питания|Тестовый режим. После теста выполните dumpsys battery reset.
dumpsys battery set level {level}|Имитировать уровень заряда|Изменяет показания для Android до dumpsys battery reset.
dumpsys battery reset|Вернуть реальные показания батареи
dumpsys deviceidle whitelist +{package}|Добавить исключение Doze
dumpsys deviceidle whitelist -{package}|Убрать исключение Doze
cmd power set-mode 1|Включить экономию энергии
cmd power set-mode 0|Выключить экономию энергии`,
    write
  );
  commands(
    hw,
    `dumpsys bluetooth_manager|Состояние и устройства Bluetooth
cmd bluetooth_manager help|Команды Bluetooth
dumpsys location|Поставщики геопозиции и GNSS|Вывод может содержать координаты. Не публикуйте его без проверки.
cmd location is-location-enabled --user {user}|Включена ли геолокация
cmd location help|Возможности геолокации
dumpsys sensorservice|Датчики и текущие подписки
dumpsys usb|Режим USB и подключённые устройства
getprop sys.usb.state|Текущая конфигурация USB
getprop sys.usb.config|Запрошенная конфигурация USB
dumpsys nfc|Состояние NFC
dumpsys accessibility|Специальные возможности
dumpsys vibrator_manager|Вибромоторы и вибрация
dumpsys biometric|Биометрические службы
dumpsys media.camera|Камеры и их использование
dumpsys input_method|Клавиатура и текущий ввод
dumpsys consumer_ir|Инфракрасный передатчик
dumpsys lights|Индикаторы и подсветка
dumpsys companiondevice|Связанные аксессуары
getprop gsm.network.type|Тип мобильного соединения
getprop gsm.sim.state|Состояние SIM
getprop gsm.operator.alpha|Название оператора
getprop gsm.operator.iso-country|Страна мобильной сети
getprop gsm.version.baseband|Версия радиомодуля`
  );
  commands(
    net,
    `ip rule show|Политики маршрутизации IPv4
ip -6 rule show|Политики маршрутизации IPv6
ip neigh|Соседние устройства в сети
ip -s link show {iface}|Счётчики интерфейса
ip route get {host}|Выбор маршрута из ADB shell
ip -4 route show table all|Все таблицы IPv4
ip -6 route show table all|Все таблицы IPv6
ip -o link show|Имена, MAC и состояние интерфейсов
dumpsys netstats detail|Статистика сетевого трафика по UID
dumpsys netpolicy|Ограничения фонового трафика
cmd netpolicy get restrict-background|Режим экономии трафика
dumpsys dnsresolver|Системный DNS-резолвер
dumpsys vpn_management|Состояние VPN
dumpsys tethering|Режим модема
dumpsys wifip2p|Wi-Fi Direct
dumpsys wifiscanner|Данные службы поиска Wi-Fi
cmd wifi get-country-code|Радиорегион Wi-Fi
cmd wifi list-networks|Сохранённые сети Wi-Fi
cmd wifi list-scan-results|Результаты сканирования Wi-Fi
settings get global private_dns_mode|Режим частного DNS
settings get global private_dns_specifier|Хост частного DNS
settings get global airplane_mode_on|Состояние авиарежима
settings get global mobile_data|Параметр мобильного интернета
settings get global data_roaming|Роуминг данных
settings get global captive_portal_mode|Проверка авторизации в сети
settings get global wifi_on|Параметр Wi-Fi
settings get global bluetooth_on|Параметр Bluetooth
ping -c 3 1.1.1.1|Проверить внешний IPv4|Отправит три ICMP-запроса на 1.1.1.1. Запрет ICMP не означает отсутствие интернета.
ping -c 3 example.com|Проверить DNS и ICMP|Проверка разрешения example.com из оболочки Android и ответа ICMP.`
  );
  commands(
    net,
    `settings put global http_proxy {proxy}|Установить системный HTTP-прокси|Прокси влияет на сетевой трафик. Используйте только доверенный сервер. Запишите прежнее значение.
settings put global http_proxy :0|Отключить глобальный HTTP-прокси`,
    danger
  );
  commands(
    display,
    `cmd display get-active-display-mode-at-start {display}|Режим дисплея на старте
cmd display get-user-preferred-display-mode {display}|Предпочтительный режим дисплея
cmd display get-match-content-frame-rate-pref|Подстройка частоты под контент
cmd display get-user-disabled-hdr-types|Отключённые стандарты HDR
dumpsys SurfaceFlinger --display-id|Физические идентификаторы дисплеев
dumpsys SurfaceFlinger --list|Слои SurfaceFlinger
dumpsys SurfaceFlinger --latency|Время вывода кадров
dumpsys color_display|Цветовые режимы и ночной свет
dumpsys uimode|Режим интерфейса
cmd uimode night|Настройка тёмной темы
settings --user {user} get system peak_refresh_rate|Верхняя граница частоты
settings --user {user} get system min_refresh_rate|Нижняя граница частоты
settings --user {user} get system screen_brightness_mode|Автоподстройка яркости
settings --user {user} get secure night_display_activated|Режим ночного света
settings --user {user} get secure accessibility_display_inversion_enabled|Инверсия цветов
settings --user {user} get secure navigation_mode|Режим системной навигации
settings --user {user} get system user_rotation|Сохранённый поворот
settings --user {user} get system show_touches|Показ касаний
settings --user {user} get system pointer_location|Режим координат касания`
  );
  row(display, 'Вывод Rockchip VOP', 'cat /sys/kernel/debug/dri/0/summary', { access: 'restricted' });
  commands(
    display,
    `cmd display set-user-preferred-display-mode {width} {height} {hz} {display}|Выбрать предпочтительное разрешение и частоту|Может пропасть изображение. Сначала проверьте доступные режимы и сохраните старое значение. Автоотката здесь нет.
cmd display clear-user-preferred-display-mode {display}|Снять предпочтение видеорежима|Возвращает выбор системе. Автоотката нет.
cmd display set-match-content-frame-rate-pref 0|Отключить подстройку частоты
cmd display set-match-content-frame-rate-pref 1|Подстраивать частоту без разрывов
cmd display set-user-disabled-hdr-types 1 2 3 4|Задать ограничения HDR|Запрашивает отключение Dolby Vision, HDR10, HLG и HDR10+. Сохраните прежний список.
cmd display set-user-disabled-hdr-types|Очистить список исключённых HDR`,
    danger
  );
  commands(
    display,
    `settings --user {user} put system font_scale {font}|Изменить размер шрифта
cmd uimode night yes|Тёмная тема
cmd uimode night no|Светлая тема
cmd uimode night auto|Автоматическая тема
ime set --user {user} {ime}|Выбрать включённую клавиатуру`,
    write
  );
  for (const [key, label] of [
    ['screen_brightness_mode', 'Автояркость'],
    ['show_touches', 'Показ касаний'],
    ['pointer_location', 'Координаты указателя'],
    ['accelerometer_rotation', 'Автоповорот']
  ]) {
    for (const n of [0, 1])
      row(
        display,
        label + (n ? ' · включить' : ' · выключить'),
        'settings --user {user} put system ' + key + ' ' + n,
        write
      );
  }
  for (const [name, label] of [
    ['window_animation_scale', 'Окна'],
    ['transition_animation_scale', 'Переходы'],
    ['animator_duration_scale', 'Длительность анимаций']
  ]) {
    row(display, label + ' · коэффициент', 'settings get global ' + name);
    row(display, label + ' · изменить', 'settings put global ' + name + ' {scale}', write);
  }
  commands(
    pkg,
    `pm list packages -U --user {user}|UID приложений
pm list packages -u --user {user}|Пакеты, включая удалённые для профиля
pm list packages -e --user {user}|Включённые пакеты
pm list packages --apex-only|Системные модули APEX
pm list instrumentation|Пакеты тестов
pm list permission-groups|Группы разрешений
pm list libraries -v|Библиотеки с версиями
pm get-app-links --user {user} {package}|Ссылки, связанные с приложением
cmd appops get --user {user} {package}|Операции приложения AppOps
cmd package resolve-activity --brief --user {user} -a android.intent.action.MAIN -c android.intent.category.HOME|Текущий домашний экран
cmd package query-activities --components --user {user} -a android.intent.action.MAIN -c android.intent.category.HOME|Все домашние экраны
dumpsys activity exit-info {package}|История завершения приложения
dumpsys activity processes {package}|Процессы приложения
dumpsys activity broadcasts {package}|Рассылки приложения
dumpsys activity providers {package}|Поставщики данных приложения
dumpsys usagestats|Статистика использования
dumpsys shortcut|Ярлыки приложений
dumpsys role|Системные роли
dumpsys notification|Служба уведомлений
dumpsys permission|Служба разрешений
dumpsys package dexopt|Состояние оптимизации приложений`
  );
  commands(
    pkg,
    `pm clear --user {user} --cache-only {package}|Очистить только кеш|Требуется поддержка --cache-only. Полная очистка данных не выполняется.
cmd package install-existing --user {user} {package}|Вернуть имеющийся пакет профилю
pm grant --user {user} {package} {perm}|Выдать запрошенное разрешение
pm revoke --user {user} {package} {perm}|Отозвать разрешение
cmd package set-home-activity --user {user} {package}|Назначить Launcher пакета
pm suspend --user {user} {package}|Приостановить приложение
pm unsuspend --user {user} {package}|Снять приостановку приложения`,
    danger
  );
  commands(
    media,
    `dumpsys media.router|Маршруты вывода мультимедиа
dumpsys media.audio_policy|Устройства вывода и политика аудио
dumpsys media.metrics|Метрики медиаслужб
dumpsys media.player|Медиаплееры
dumpsys media_projection|Проекция экрана
dumpsys media.extractor|Доступные экстракторы
cmd media_session help|Доступные действия медиасессий
cmd hdmi_control help|Возможности HDMI-CEC
cmd hdmi_control cec_setting get hdmi_cec_enabled|Состояние HDMI-CEC
settings get global encoded_surround_output|Цифровой многоканальный звук`
  );
  commands(
    media,
    `cmd hdmi_control onetouchplay|HDMI-CEC · включить ТВ и выбрать источник
cmd hdmi_control setarc on|Включить HDMI ARC
cmd hdmi_control setarc off|Выключить HDMI ARC
cmd hdmi_control setsystemaudiomode on|Выбрать внешнюю аудиосистему по HDMI
cmd hdmi_control setsystemaudiomode off|Отключить системное аудио HDMI
cmd hdmi_control deviceselect {cec}|Переключить источник HDMI-CEC`,
    danger
  );
  for (const [index, label] of [
    'Разговор',
    'Система',
    'Звонок',
    'Музыка',
    'Будильник',
    'Уведомления',
    'Bluetooth SCO'
  ].entries()) {
    const base = 'cmd media_session volume --stream ' + index;
    row(media, label + ' · узнать громкость', base + ' --get');
    row(media, label + ' · установить громкость', base + ' --set {volume}', write);
  }
  for (const [k, v] of Object.entries(keys)) {
    if (['WAKEUP', 'SLEEP', 'HOME', 'BACK', 'VOLUME_UP', 'VOLUME_DOWN', 'VOLUME_MUTE', 'MEDIA_PLAY_PAUSE'].includes(k))
      continue;
    const label =
      {
        APP_SWITCH: 'Недавние приложения',
        MENU: 'Меню',
        NOTIFICATION: 'Панель уведомлений',
        SETTINGS: 'Настройки',
        CAMERA: 'Камера',
        DPAD_UP: 'Вверх',
        DPAD_DOWN: 'Вниз',
        DPAD_LEFT: 'Влево',
        DPAD_RIGHT: 'Вправо',
        DPAD_CENTER: 'ОК',
        DEL: 'Удалить слева',
        FORWARD_DEL: 'Удалить справа',
        SPACE: 'Пробел',
        MEDIA_NEXT: 'Следующая дорожка',
        MEDIA_PREVIOUS: 'Предыдущая дорожка'
      }[k] || k;
    row('Кнопки Android', label, 'input keyevent ' + v, { description: 'KEYCODE_' + k + ' · ' + label, risk: 'input' });
  }
  commands(
    'Файлы и накопители',
    `sm list-disks|Обнаруженные диски
sm list-volumes all|Все тома и SD-карты
sm get-primary-storage-uuid|Основное хранилище
dumpsys mount|Состояние хранилища
dumpsys storaged|Статистика операций записи и чтения
cat /proc/mounts|Таблица смонтированных томов
cat /proc/partitions|Размеры разделов
du -sh /sdcard/Download|Размер папки загрузок
du -sh /sdcard/DCIM|Размер папки камеры`
  );
  commands(
    tools,
    `getprop sys.boot.reason|Последняя причина загрузки
getprop ro.boot.bootreason|Причина перезапуска от загрузчика
getprop ro.build.version.incremental|Внутренняя версия сборки
getprop ro.product.first_api_level|API заводской версии Android
getprop ro.soc.model|Модель процессора
getprop ro.soc.manufacturer|Производитель процессора
getprop ro.product.cpu.abilist64|64-битные архитектуры
getprop ro.build.characteristics|Тип Android-устройства
getprop ro.build.version.codename|Кодовое имя Android
getprop ro.boot.slot_suffix|Активный слот прошивки
getprop ro.boot.verifiedbootstate|Статус Verified Boot
getprop ro.crypto.state|Статус шифрования накопителя
dumpsys procstats --hours 3|Работа процессов за 3 часа
dumpsys activity lastanr|Последнее зависание ANR
dumpsys activity lastanr-traces|Трассировка последнего ANR
dumpsys activity exit-info|Причины завершения всех процессов
dumpsys time_detector|Автовыбор даты и времени
dumpsys time_zone_detector|Автовыбор часового пояса
dumpsys alarm|Системные таймеры
dumpsys user|Профили пользователей
dumpsys rollback|Служба откатов приложений
dumpsys dropbox|События сбоев Android
dumpsys runtime|Состояние среды Android
dumpsys hardware_properties|Аппаратные датчики системы
cat /proc/loadavg|Средняя нагрузка
cat /proc/stat|Счётчики процессорного времени
cat /proc/pressure/memory|Давление на память
cat /proc/pressure/io|Ожидание ввода-вывода
cat /proc/pressure/cpu|Дефицит процессорного времени
cat /proc/{pid}/status|Статус процесса
logcat -d --pid={pid} -t 500|Последние события по PID
logcat -g|Размеры буферов Logcat
perfetto --help|Возможности Perfetto
screenrecord --help|Возможности записи MP4
cmd jobscheduler help|Команды планировщика
cmd notification help|Команды уведомлений
cmd webviewupdate help|Команды WebView
cmd time_detector help|Возможности синхронизации времени
cmd time_zone_detector help|Возможности выбора часового пояса`
  );
  commands(
    tools,
    'am instrument -w {runner}|Запустить установленные инструментальные тесты|Выполняйте только доверенный набор тестов. Он может менять состояние приложения.',
    danger
  );
  const screens = {
    SETTINGS: 'Основные параметры',
    APPLICATION_SETTINGS: 'Управление приложениями',
    MANAGE_APPLICATIONS_SETTINGS: 'Все приложения',
    HOME_SETTINGS: 'Выбор Launcher',
    BLUETOOTH_SETTINGS: 'Bluetooth',
    LOCATION_SOURCE_SETTINGS: 'Геолокация',
    NFC_SETTINGS: 'NFC',
    ACCESSIBILITY_SETTINGS: 'Специальные возможности',
    SOUND_SETTINGS: 'Звук',
    DISPLAY_SETTINGS: 'Дисплей',
    WIFI_SETTINGS: 'Wi-Fi',
    WIRELESS_SETTINGS: 'Беспроводные сети',
    VPN_SETTINGS: 'VPN',
    DATA_ROAMING_SETTINGS: 'Роуминг',
    DATA_USAGE_SETTINGS: 'Трафик',
    BATTERY_SAVER_SETTINGS: 'Энергосбережение',
    IGNORE_BATTERY_OPTIMIZATION_SETTINGS: 'Оптимизация батареи',
    INTERNAL_STORAGE_SETTINGS: 'Память',
    APPLICATION_DEVELOPMENT_SETTINGS: 'Для разработчиков',
    DEVICE_INFO_SETTINGS: 'Об устройстве',
    CAST_SETTINGS: 'Трансляция экрана',
    NOTIFICATION_SETTINGS: 'Уведомления',
    CAPTIONING_SETTINGS: 'Субтитры',
    PRIVACY_SETTINGS: 'Конфиденциальность',
    SECURITY_SETTINGS: 'Безопасность',
    ZEN_MODE_SETTINGS: 'Не беспокоить',
    NIGHT_DISPLAY_SETTINGS: 'Ночной режим',
    MANAGE_DEFAULT_APPS_SETTINGS: 'Приложения по умолчанию',
    INPUT_METHOD_SUBTYPE_SETTINGS: 'Раскладки ввода',
    USER_SETTINGS: 'Пользователи',
    SYNC_SETTINGS: 'Синхронизация',
    APN_SETTINGS: 'Точки доступа APN',
    MEMORY_CARD_SETTINGS: 'Внешний накопитель',
    PRINT_SETTINGS: 'Печать',
    DEVICE_NAME_SETTINGS: 'Имя устройства'
  };
  for (const [name, title] of Object.entries(screens))
    row('Открыть раздел Android', title, 'am start -W --user current -a android.settings.' + name, {
      risk: 'input',
      access: 'firmware'
    });
  for (const [name, title] of Object.entries({
    APPLICATION_DETAILS_SETTINGS: 'Карточка приложения',
    MANAGE_OVERLAY_PERMISSION: 'Поверх других окон',
    MANAGE_WRITE_SETTINGS: 'Изменение системных настроек',
    MANAGE_APP_ALL_FILES_ACCESS_PERMISSION: 'Доступ ко всем файлам',
    APP_OPEN_BY_DEFAULT_SETTINGS: 'Открытие по умолчанию'
  })) {
    row(
      'Открыть раздел Android',
      title,
      'am start -W --user {user} -a android.settings.' + name + ' -d package:{package}',
      { risk: 'input', access: 'firmware' }
    );
  }
}
module.exports = { groups, extend };
