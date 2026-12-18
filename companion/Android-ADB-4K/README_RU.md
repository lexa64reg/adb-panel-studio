# Android-панель 4K: справочник ADB и PowerShell-скрипты

Проверено по документации Android/AOSP 16.12.2026. Команды для Windows PowerShell 5.1/7. На Linux/macOS сами команды `adb` почти такие же; фильтрация и запуск `.ps1` отличаются.

Версия Android, оболочка производителя и права `shell` определяют доступность команд. Обозначение **[зависит от прошивки]** означает: сначала посмотрите `help` на самой панели. Готовые скрипты работают с основным дисплеем `0`; для остальных экранов ниже приведены отдельные команды.

## Содержание

1. [Подготовка и выбор устройства](#1-подготовка-и-выбор-устройства)
2. [USB](#2-usb)
3. [ADB по сети](#3-adb-по-сети)
4. [Информация о панели](#4-информация-о-панели)
5. [Список, установка и удаление приложений](#5-список-установка-и-удаление-приложений)
6. [Запуск приложений и активностей](#6-запуск-приложений-и-активностей)
7. [4K, разрешение, DPI и сохранение](#7-4k-разрешение-dpi-и-сохранение)
8. [Поворот, яркость, частота и другие параметры экрана](#8-поворот-яркость-частота-и-другие-параметры-экрана)
9. [Панель без сна и режим киоска](#9-панель-без-сна-и-режим-киоска)
10. [Разрешения и работа в фоне](#10-разрешения-и-работа-в-фоне)
11. [Нажатия, ввод и сенсор](#11-нажатия-ввод-и-сенсор)
12. [Файлы, скриншоты и запись видео](#12-файлы-скриншоты-и-запись-видео)
13. [Логи и диагностика](#13-логи-и-диагностика)
14. [CPU, память, хранилище и температура](#14-cpu-память-хранилище-и-температура)
15. [Wi-Fi, Ethernet и сеть](#15-wi-fi-ethernet-и-сеть)
16. [Звук, время, WebView и системные свойства](#16-звук-время-webview-и-системные-свойства)
17. [Перезагрузка и root](#17-перезагрузка-и-root)
18. [Как найти остальные команды](#18-как-найти-остальные-команды)
19. [Готовые скрипты](#19-готовые-скрипты)
20. [Типовые ошибки](#20-типовые-ошибки)

## 1. Подготовка и выбор устройства

Скачайте [официальный SDK Platform-Tools для Windows](https://developer.android.com/tools/releases/platform-tools), распакуйте, например, в `C:\ADB`. Android Studio для этого не нужна. Файлы `adb.exe` и DLL из архива оставьте вместе.

```powershell
# Только для текущего окна PowerShell, если adb ещё не в PATH:
$env:Path = 'C:\ADB;' + $env:Path

adb version
adb help
adb start-server
adb devices -l
```

Далее в примерах используется переменная `$S`: замените значение на идентификатор из `adb devices -l`.

```powershell
$S = 'SERIAL_ИЗ_ADB_DEVICES'   # USB
# Или после сетевого подключения:
$S = '192.168.1.50:5555'

adb -s $S get-state
adb -s $S get-serialno
adb -s $S shell id
```

`-s` выбирает конкретное устройство. `adb -d ...` выбирает единственное USB-устройство. При двух подключениях к одной панели, например USB и TCP, всё равно указывайте `-s`. Переменная `$S` относится только к текущему окну PowerShell. Если подключена одна панель, `-s $S` можно опустить. Синтаксис опций: [справочник ADB](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/user/adb.1.md).

## 2. USB

1. На панели откройте «О планшете/устройстве», нажмите «Номер сборки» обычно 7 раз.
2. В «Для разработчиков» включите «Отладка по USB».
3. Используйте USB-порт панели с функцией **device/OTG/service** и кабель с передачей данных. Обычный USB-A host-порт панели часто не подходит; назначение смотрите в её инструкции.
4. При запросе подтвердите RSA-ключ компьютера на панели. В Windows может понадобиться ADB-драйвер производителя.

```powershell
adb devices -l
adb -d shell getprop ro.product.model
```

Нормальное состояние — `device`. `unauthorized` требует подтверждения на панели; `offline` означает, что транспорт есть, но рабочее соединение не установлено. Условия USB-подключения: [документация Android](https://developer.android.com/tools/adb#Enabling).

## 3. ADB по сети

### Вариант A: включить через USB, затем подключиться по IP

Подходит для многих старых панелей и устройств без меню беспроводного сопряжения. Компьютер должен иметь сетевой доступ к IP панели; панель может быть подключена по Ethernet.

```powershell
# Выполняется при работающем USB-подключении:
adb -d shell ip -4 addr
adb -d shell ip route
adb -d tcpip 5555

# IP замените на адрес своей панели:
adb connect 192.168.1.50:5555
adb devices -l
$S = '192.168.1.50:5555'
adb -s $S shell getprop ro.product.model

# Проверка TCP-порта с компьютера:
Test-NetConnection 192.168.1.50 -Port 5555
```

USB-кабель можно отключить после проверки соединения. `adb tcpip 5555` перезапускает `adbd`; текущий транспорт может кратко пропасть. На обычной прошивке после перезагрузки сетевой режим может выключиться. Сохранение зависит от производителя, универсальной команды без дополнительных прав нет.

```powershell
# Только разорвать соединение со стороны компьютера:
adb disconnect 192.168.1.50:5555

# Переключить adbd панели обратно в USB-режим:
adb -s 192.168.1.50:5555 usb
```

`disconnect` не закрывает порт на панели. Классический TCP-режим не даёт защиты TLS-сопряжения; используйте его в доверенной локальной сети и не пробрасывайте порт 5555 в Интернет. Процедура: [Android: USB → TCP/IP](https://developer.android.com/tools/adb#wireless-adb-android-10).

### Вариант B: беспроводная отладка с сопряжением

При наличии меню «Беспроводная отладка»: на обычном Android эта возможность доступна с Android 11; для Android TV документация указывает Android 13+. Производитель панели может её убрать.

Откройте «Для разработчиков → Беспроводная отладка → Сопряжение по коду». Введите код по запросу `adb pair`:

```powershell
# Порт сопряжения из окна с кодом:
adb pair 192.168.1.50:37123

# Порт подключения из основного экрана беспроводной отладки:
adb connect 192.168.1.50:39877
adb devices -l
$S = '192.168.1.50:39877'

# Обнаруженные службы, если поддерживается mDNS:
adb mdns services
```

**Порт сопряжения и порт подключения обычно разные.** Здесь не следует автоматически подставлять `5555`. После переподключения к сети порт может измениться. Для выключения выключите «Беспроводную отладку» на панели; для отмены доверия удалите компьютер из списка сопряжённых устройств. Подробности: [официальное руководство](https://developer.android.com/tools/adb#wireless).

### Wi-Fi с подключённым Ethernet

В расширении откройте **Сеть и браузер → Wi-Fi при активном Ethernet**. Подготовьте USB-отладку, так как при смене сети связь может оборваться. Замените `SERIAL` идентификатором устройства.

```powershell
adb -s SERIAL shell settings get global wifi_always_requested
adb -s SERIAL shell cmd wifi status
adb -s SERIAL shell ip -4 addr show wlan0
```

Запомните исходное значение. Для постоянного запроса Wi-Fi на поддерживаемой прошивке используется `adb -s SERIAL shell settings put global wifi_always_requested 1`. Если раньше было `0`, верните `0`. Если было `null`, удалите ключ командой `adb -s SERIAL shell settings delete global wifi_always_requested`. Для подключения к защищённой сети используйте скрытое поле пароля в расширении. [Пошаговая инструкция](../../docs/NETWORK_RU.md#wi-fi-при-активном-ethernet).

### Язык, страна и локаль

**Не все команды доступны обычному пользователю ADB.** Для смены системной локали нужны дополнительные права. При отказе откройте меню языка. Язык отдельного приложения поддерживается с Android 13. Подставьте имя установленного пакета и номер профиля.

```powershell
adb -s SERIAL shell am get-current-user
adb -s SERIAL shell am get-config
adb -s SERIAL shell settings --user 0 get system system_locales
adb -s SERIAL shell am start -W --user current -a android.settings.LOCALE_SETTINGS
adb -s SERIAL shell cmd locale get-app-locales com.example.player --user 0
```

В расширении откройте **Управление → Язык, страна и локаль**. [Смена региона, язык приложения, часы и возврат прежних настроек](../../docs/LOCALE_RU.md).

## 4. Информация о панели

```powershell
adb -s $S shell getprop ro.product.manufacturer
adb -s $S shell getprop ro.product.model
adb -s $S shell getprop ro.product.device
adb -s $S shell getprop ro.board.platform
adb -s $S shell getprop ro.hardware
adb -s $S shell getprop ro.build.version.release
adb -s $S shell getprop ro.build.version.sdk
adb -s $S shell getprop ro.build.version.security_patch
adb -s $S shell getprop ro.build.fingerprint
adb -s $S shell getprop ro.product.cpu.abilist
adb -s $S shell getprop ro.build.type
adb -s $S shell getprop ro.debuggable
adb -s $S shell getprop ro.serialno
adb -s $S shell uname -a
adb -s $S shell uptime
adb -s $S shell date
adb -s $S shell am get-current-user
adb -s $S shell pm list users
```

Полный набор свойств:

```powershell
adb -s $S shell getprop | Set-Content -Encoding UTF8 .\properties.txt
adb -s $S shell getprop | Select-String 'display|density|hdmi|rotation|soc|board|serial'
```

Отсутствующее свойство часто возвращает пустую строку. `ro.product.cpu.abilist` полезно проверять перед установкой APK с нативными библиотеками.

## 5. Список, установка и удаление приложений

### Полный список пакетов

```powershell
# Все установленные пакеты пользователя 0, включая системные:
adb -s $S shell pm list packages --user 0

# Системные / сторонние / включённые / отключённые:
adb -s $S shell pm list packages -s --user 0
adb -s $S shell pm list packages -3 --user 0
adb -s $S shell pm list packages -e --user 0
adb -s $S shell pm list packages -d --user 0

# Пути APK, установщик, UID и versionCode; отдельные флаги зависят от Android:
adb -s $S shell pm list packages -f --user 0
adb -s $S shell pm list packages -i --user 0
adb -s $S shell pm list packages -U --user 0
adb -s $S shell pm list packages --show-versioncode --user 0

# Также известные системе удалённые пакеты; это уже не список установленных:
adb -s $S shell pm list packages -u --user 0

# Фильтр по подстроке package name:
adb -s $S shell pm list packages webview

# Сохранение списка на компьютере:
adb -s $S shell pm list packages -f --user 0 | Set-Content -Encoding UTF8 .\apps-all.txt
```

Для другого Android-пользователя замените `0` на его ID. Текущий ID показывает `am get-current-user`. Идентификатор пакета вроде `com.example.player` отличается от названия под иконкой. Для читаемых названий и всех объявленных компонентов можно исследовать манифест/ресурсы APK; обычный `pm list packages` показывает package names.

```powershell
$Pkg = 'com.example.player'   # Замените на реальный пакет
adb -s $S shell pm path $Pkg
adb -s $S shell dumpsys package $Pkg
adb -s $S shell dumpsys package $Pkg | Select-String 'versionName|versionCode|minSdk|targetSdk|firstInstallTime|lastUpdateTime|enabled='
adb -s $S shell pm list features
adb -s $S shell pm list libraries
```

### Установка

```powershell
adb -s $S install 'C:\APK\player.apk'

# Обновление с сохранением данных при совместимой подписи:
adb -s $S install -r 'C:\APK\player.apk'

# Выдать запрашиваемые runtime-разрешения при установке:
adb -s $S install -r -g 'C:\APK\player.apk'

# Тестовый APK; понижение версии допускается не для всех пакетов:
adb -s $S install -t 'C:\APK\test.apk'
adb -s $S install -r -d 'C:\APK\debug-old-version.apk'

# Один пакет из нескольких split APK:
adb -s $S install-multiple -r 'C:\APK\base.apk' 'C:\APK\split_config.arm64_v8a.apk' 'C:\APK\split_config.xxhdpi.apk'

# Если потоковая установка не работает:
adb -s $S install --no-streaming -r 'C:\APK\player.apk'
```

`.aab` нельзя установить как одиночный APK. Для split-пакета нужны подходящие части одной версии и подписи. `-g` не выдаёт все специальные доступы, например право рисовать поверх окон. Детали флагов установки: [ADB man page](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/user/adb.1.md#app-installation).

### Остановка, очистка, отключение, удаление

```powershell
# Остановка процесса приложения:
adb -s $S shell am force-stop --user 0 $Pkg

# Удаление пользовательского приложения вместе с данными:
adb -s $S uninstall $Pkg

# Удаление с просьбой сохранить данные/кэш:
adb -s $S uninstall -k $Pkg

# Удалить пакет только для пользователя 0:
adb -s $S shell pm uninstall --user 0 $Pkg

# Восстановить для пользователя пакет, APK которого остался в системе:
adb -s $S shell cmd package install-existing --user 0 $Pkg

# Обратимое отключение/включение для пользователя:
adb -s $S shell pm disable-user --user 0 $Pkg
adb -s $S shell pm enable --user 0 $Pkg

# СБРОС ДАННЫХ ПРИЛОЖЕНИЯ: удалит настройки, аккаунты и его локальные данные:
adb -s $S shell pm clear --user 0 $Pkg
```

`pm uninstall --user 0` для предустановленного приложения обычно не удаляет APK из системного раздела. `install-existing` не возвращает удалённые пользовательские данные и не скачивает исчезнувший APK. Не отключайте системный интерфейс, настройки или текущий launcher без рабочего способа возврата. Синтаксис и различия пользовательских состояний: [PackageManager AOSP](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/pm/PackageManagerShellCommand.java).

## 6. Запуск приложений и активностей

### Найти входную активность

```powershell
# Обычный launcher:
adb -s $S shell cmd package resolve-activity --brief --user 0 -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p $Pkg

# TV launcher:
adb -s $S shell cmd package resolve-activity --brief --user 0 -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -p $Pkg

# Все launcher-активности, подходящие под такой Intent:
adb -s $S shell cmd package query-activities --components --user 0 -a android.intent.action.MAIN -c android.intent.category.LAUNCHER
adb -s $S shell cmd package query-activities --components --user 0 -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER
```

`query-activities` показывает совпадения с заданным Intent, а не все внутренние Activity приложения. Для полного перечня объявленных Activity, aliases, services и receivers изучайте манифест всех APK пакета:

```powershell
# 1. Посмотрите реальные пути base.apk и splits:
adb -s $S shell pm path $Pkg

# 2. Подставьте реальный путь из вывода, убрав префикс package:
adb -s $S pull '/data/app/REAL_PATH/base.apk' '.\base.apk'

# 3. apkanalyzer — отдельный инструмент Android SDK Command-Line Tools:
apkanalyzer manifest print '.\base.apk' | Set-Content -Encoding UTF8 .\AndroidManifest.xml
```

Если компоненты объявлены в split APK, исследуйте и их манифесты. Команда анализа: [apkanalyzer](https://developer.android.com/tools/apkanalyzer#usage).

### Запустить

```powershell
# Компонент из resolve-activity; имя здесь демонстрационное:
adb -s $S shell am start -W --user 0 -n com.example.player/.MainActivity

# По launcher Intent с ограничением пакетом:
adb -s $S shell am start -W --user 0 -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p $Pkg

# Вариант для TV:
adb -s $S shell am start -W --user 0 -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -p $Pkg

# Другой дисплей, если поддерживается Android и приложение:
adb -s $S shell am start -W --user 0 --display 1 -n com.example.player/.MainActivity

# Простой запуск без знания компонента; отправляет одно событие Monkey:
adb -s $S shell monkey -p $Pkg -c android.intent.category.LAUNCHER 1
```

`-W` ожидает результат запуска; `am start -S ...` сначала принудительно остановит пакет. Активность с `exported=false` или защищённая специальным permission может быть недоступна ADB shell, даже если её имя известно.

```powershell
# Extras для приложения, которое действительно их обрабатывает:
adb -s $S shell am start -n com.example.player/.MainActivity --es mode kiosk --ez fullscreen true --ei screen 1

# Открыть URL; кавычки вокруг remote-команды сохраняют & внутри URL:
adb -s $S shell 'am start -a android.intent.action.VIEW -d "https://example.com/?a=1&b=2"'

# Системные экраны:
adb -s $S shell am start -a android.settings.SETTINGS
adb -s $S shell am start -a android.settings.DISPLAY_SETTINGS
adb -s $S shell am start -a android.settings.WIFI_SETTINGS
adb -s $S shell am start -a android.settings.APPLICATION_DEVELOPMENT_SETTINGS
adb -s $S shell am start -a android.settings.APPLICATION_DETAILS_SETTINGS -d "package:$Pkg"

# Текущее окно и активность:
adb -s $S shell dumpsys window | Select-String 'mCurrentFocus|mFocusedApp'
adb -s $S shell dumpsys activity activities | Select-String 'topResumedActivity|mResumedActivity|ResumedActivity'
```

Для собственных сервисов и receiver, которые разрешают внешний вызов:

```powershell
adb -s $S shell am startservice --user 0 -n com.example.player/.ExampleService
adb -s $S shell am start-foreground-service --user 0 -n com.example.player/.ExampleService
adb -s $S shell am stopservice --user 0 -n com.example.player/.ExampleService
adb -s $S shell am broadcast --user 0 -a com.example.player.RELOAD -p $Pkg
```

Имена `ExampleService` и action надо заменить на предусмотренные приложением. Ограничения запуска и набор опций проверяйте через `am help`; [реализация ActivityManager](https://android.googlesource.com/platform/frameworks/base/+/master/services/core/java/com/android/server/am/ActivityManagerShellCommand.java).

## 7. 4K, разрешение, DPI и сохранение

### Прочитать состояние

```powershell
adb -s $S shell wm size
adb -s $S shell wm density
adb -s $S shell dumpsys display
adb -s $S shell dumpsys window displays
adb -s $S shell dumpsys SurfaceFlinger

# Быстрая фильтрация; названия полей отличаются у производителей:
adb -s $S shell dumpsys display | Select-String 'DisplayDeviceInfo|DisplayInfo|supportedModes|activeMode|modeId|density|rotation|refreshRate'
```

Пример:

```text
Physical size: 3840x2160
Override size: 1920x1080
Physical density: 320
Override density: 160
```

`Physical size/density` — базовые значения, которые видит WindowManager. `Override` — принудительно установленные значения; если переопределения нет или оно совпадает с базовым, строка может отсутствовать. Эти поля сами по себе не доказывают физическое разрешение матрицы или режим HDMI.

Различайте:

- **Матрица/HDMI-режим:** разрешение и частота физического вывода.
- **Логический размер Android:** `wm size`, влияет на рабочую область и отрисовку приложений.
- **Логическая плотность:** `wm density`, влияет на размеры интерфейса в `dp`; это не измерение физического PPI панели.

Снижение `wm size` часто уменьшает нагрузку от интерфейса, но не гарантирует смену HDMI-тайминга. Видео может выводиться отдельным аппаратным слоем; скриншот рабочего стола не является полной проверкой качества 4K-видео. Реальные режимы смотрите в `dumpsys display`, SurfaceFlinger и меню/SDK производителя.

### Изменить и сохранить

```powershell
# UHD 4K, пример плотности 320:
adb -s $S shell wm size 3840x2160
adb -s $S shell wm density 320

# Full HD, пример плотности 160:
adb -s $S shell wm size 1920x1080
adb -s $S shell wm density 160

# Только размер интерфейса, без смены разрешения:
adb -s $S shell wm density 240

# Проверка результата:
adb -s $S shell wm size
adb -s $S shell wm density
```

**В стандартном Android `wm size` и `wm density` сохраняются сразу, в том числе после перезагрузки. Отдельная команда «сохранить» не нужна.** Плотность применяется для текущего Android-пользователя. Производитель может переопределить эти значения при загрузке или HDMI hotplug; проверьте после `adb reboot`. Механизм хранения: [DisplayWindowSettings AOSP](https://android.googlesource.com/platform/frameworks/base/+/master/services/core/java/com/android/server/wm/DisplayWindowSettings.java).

Не записывайте вручную `display_size_forced`/`display_density_forced` вместо `wm`: изменение записи в Settings не гарантирует немедленного пересоздания конфигурации дисплея.

### Временно, с возвратом предыдущих значений

У `wm size/density` нет универсального флага «только до перезагрузки». Скрипт ниже сохранит предыдущие значения в JSON, применит тестовые на 30 секунд и затем восстановит прежние:

```powershell
.\Panel-Display.ps1 -Action Test -Serial $S -Size 1920x1080 -Density 160 -Seconds 30

# Проверить только плотность:
.\Panel-Display.ps1 -Action Test -Serial $S -Density 240 -Seconds 30

# Оставить выбранные значения:
.\Panel-Display.ps1 -Action Apply -Serial $S -Size 3840x2160 -Density 320
```

Таймер работает **на компьютере**. Окно PowerShell и ADB-соединение должны оставаться открытыми. Закрытие процесса, потеря сети, перезагрузка или смена Android-пользователя могут помешать возврату. Это временная проверка с откатом, а не несохраняемый режим Android. Скрипт напечатает путь к резервному JSON; его можно применить командой `Restore` после восстановления соединения.

### Сбросить или восстановить

```powershell
# Снять только принудительный размер и плотность:
adb -s $S shell wm size reset
adb -s $S shell wm density reset

# Восстановить именно прежние значения из своего снимка:
.\Panel-Display.ps1 -Action Restore -Serial $S -StatePath '.\records\display-YYYYMMDD-HHMMSS-fff\display-state.json'
```

`reset` возвращает базовые значения прошивки, которые могут отличаться от ваших предыдущих пользовательских настроек. Снимок привязан к серийному идентификатору/сетевому транспорту и пользователю. При переходе USB → IP используйте исходный транспорт либо примените значения из JSON вручную. Снимок охватывает только `size` и `density` дисплея 0; поворот, яркость и физический режим он не сохраняет.

### Как выбирать DPI

Приближённо `dp = px × 160 / density`. При неизменном разрешении **больше DPI → крупнее элементы**, **меньше DPI → мельче элементы**. Единицы и преобразование: [Android: плотность экрана](https://developer.android.com/training/multiscreen/screendensities).

| Разрешение | Плотность | Приблизительная рабочая область в dp |
|---|---:|---:|
| 3840×2160 | 160 | 3840×2160 |
| 3840×2160 | 240 | 2560×1440 |
| 3840×2160 | 320 | 1920×1080 |
| 3840×2160 | 480 | 1280×720 |
| 1920×1080 | 160 | 1920×1080 |

Переход `3840×2160 @ 320` → `1920×1080 @ 160` примерно сохраняет компоновку в dp. Это примеры, а не универсальная калибровка для панели: подходящий размер зависит от диагонали и расстояния до зрителя. Размер текста отдельно влияет `font_scale`.

### Несколько дисплеев [зависит от прошивки]

```powershell
adb -s $S shell cmd display get-displays
adb -s $S shell wm help
adb -s $S shell wm size -d 1
adb -s $S shell wm density -d 1
adb -s $S shell wm size 1920x1080 -d 1
adb -s $S shell wm density 160 -d 1
adb -s $S shell wm size reset -d 1
adb -s $S shell wm density reset -d 1
```

Не считайте HDMI автоматически дисплеем `1`: проверьте ID и поддержку `-d`. Команды `wm`: [исходный код и встроенная справка](https://android.googlesource.com/platform/frameworks/base/+/master/services/core/java/com/android/server/wm/WindowManagerShellCommand.java).

## 8. Поворот, яркость, частота и другие параметры экрана

### Поворот

```powershell
# На новых системах:
adb -s $S shell wm user-rotation
adb -s $S shell wm user-rotation lock 0
adb -s $S shell wm user-rotation lock 1
adb -s $S shell wm user-rotation lock 2
adb -s $S shell wm user-rotation lock 3
adb -s $S shell wm user-rotation free

# Альтернатива через настройки; сначала прочитайте исходные значения:
adb -s $S shell settings --user current get system accelerometer_rotation
adb -s $S shell settings --user current get system user_rotation
adb -s $S shell settings --user current put system accelerometer_rotation 0
adb -s $S shell settings --user current put system user_rotation 1

# Разрешить автоматический поворот:
adb -s $S shell settings --user current put system accelerometer_rotation 1
```

`0/1/2/3` — 0/90/180/270° относительно естественной ориентации устройства. Естественная ориентация панели может быть альбомной. Перестановка ширины и высоты в `wm size` сама по себе не является командой поворота.

Приложения и OEM могут принудительно выбирать ориентацию. Если в `wm help` есть соответствующие команды:

```powershell
adb -s $S shell wm fixed-to-user-rotation enabled
adb -s $S shell wm set-ignore-orientation-request true

# Вернуть стандартное поведение:
adb -s $S shell wm fixed-to-user-rotation default
adb -s $S shell wm set-ignore-orientation-request false
```

### Яркость и текст

```powershell
adb -s $S shell settings --user current get system screen_brightness_mode
adb -s $S shell settings --user current get system screen_brightness
adb -s $S shell settings --user current put system screen_brightness_mode 0
adb -s $S shell settings --user current put system screen_brightness 180

# Более новый интерфейс: число 0..1, если команда есть в help:
adb -s $S shell cmd display help
adb -s $S shell cmd display set-brightness 0.7

adb -s $S shell settings --user current get system font_scale
adb -s $S shell settings --user current put system font_scale 1.0
```

Шкала `screen_brightness` обычно 0..255, но у производителя может отличаться. На HDMI-панели подсветку может регулировать внешний контроллер, и эти настройки тогда не влияют на неё. Изменения `settings put` обычно сохраняются; для возврата используйте считанное исходное значение.

### Физический режим вывода и частота [зависит от прошивки]

```powershell
adb -s $S shell dumpsys display
adb -s $S shell cmd display help

# Только если команды есть в help и такой режим есть в supportedModes:
adb -s $S shell cmd display get-user-preferred-display-mode 0
adb -s $S shell cmd display set-user-preferred-display-mode 3840 2160 60 0

# Удалить пользовательское предпочтение:
adb -s $S shell cmd display clear-user-preferred-display-mode 0
```

Это запрос предпочтительного физического режима, а не гарантия фиксированного вывода: учитываются драйвер, EDID, режимы панели и политика Android. Сначала сохраните прежнее предпочтение; `clear` удаляет его, а не восстанавливает ранее заданное. Точный синтаксис: [DisplayManager AOSP](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/display/DisplayManagerShellCommand.java).

Настройки частоты через ключи ниже существуют на части прошивок; наличие записи не доказывает её использование:

```powershell
adb -s $S shell settings --user current get system peak_refresh_rate
adb -s $S shell settings --user current get system min_refresh_rate
# Применять только после проверки поддержки и записи прежних значений:
adb -s $S shell settings --user current put system peak_refresh_rate 60.0
adb -s $S shell settings --user current put system min_refresh_rate 60.0
```

### Масштабирование [зависит от прошивки]

```powershell
adb -s $S shell wm scaling auto
# Необычный вариант без штатного масштабирования, может дать поля/обрезку:
adb -s $S shell wm scaling off
```

Для обычной работы оставляйте `auto`. Старые инструкции с `wm overscan` часто неприменимы к современному Android: эта команда удалена из AOSP начиная с Android 11. Не используйте `wm reset` как синоним сброса DPI: на новых версиях он сбрасывает больше параметров дисплея.

## 9. Панель без сна и режим киоска

```powershell
adb -s $S shell settings --user current get system screen_off_timeout

# Тайм-аут в миллисекундах: 30 минут:
adb -s $S shell settings --user current put system screen_off_timeout 1800000

# Не засыпать при питании от зарядного источника:
adb -s $S shell settings get global stay_on_while_plugged_in
adb -s $S shell svc power stayon true

# Выключить эту настройку:
adb -s $S shell svc power stayon false

# Разбудить/усыпить экран без переключателя состояния:
adb -s $S shell input keyevent KEYCODE_WAKEUP
adb -s $S shell input keyevent KEYCODE_SLEEP

# Состояние питания:
adb -s $S shell dumpsys power
adb -s $S shell dumpsys dreams
```

`stayon` действует, когда Android считает устройство подключённым к питанию. Встроенный БП панели не всегда отражается как AC/USB charging. Если не работает, нужны настройки OEM либо приложение с подходящим wake lock. Семантика `stayon`: [AOSP PowerCommand](https://android.googlesource.com/platform/frameworks/base/+/master/cmds/svc/src/com/android/commands/svc/PowerCommand.java).

```powershell
# Убрать анимации; перед изменением считайте и запишите исходные значения:
adb -s $S shell settings get global window_animation_scale
adb -s $S shell settings get global transition_animation_scale
adb -s $S shell settings get global animator_duration_scale
adb -s $S shell settings put global window_animation_scale 0
adb -s $S shell settings put global transition_animation_scale 0
adb -s $S shell settings put global animator_duration_scale 0
```

Для выбранного launcher, действительно объявляющего `MAIN/HOME`:

```powershell
# Сначала узнать текущий Home:
adb -s $S shell cmd package resolve-activity --brief --user 0 -a android.intent.action.MAIN -c android.intent.category.HOME

# Назначить свой Home, если пакет поддерживает эту роль:
adb -s $S shell cmd package set-home-activity --user 0 com.example.kiosk/.HomeActivity
adb -s $S shell input keyevent KEYCODE_HOME
```

Произвольный видеоплеер так launcher не становится. Автозапуск после включения питания требует поддержки приложения, Home-роли или механизма производителя.

Для некоторых старых прошивок работает скрытие системных панелей:

```powershell
adb -s $S shell settings get global policy_control
adb -s $S shell settings put global policy_control immersive.full=com.example.player
# Если исходного ключа не было, удалить своё переопределение:
adb -s $S shell settings delete global policy_control
```

`policy_control` часто игнорируется на новых Android/TV; надёжный полноэкранный режим реализуется приложением. Настоящий киоск с запретом выхода требует Lock Task/Device Owner или OEM API. Одной универсальной ADB-команды для этого нет; назначение Device Owner имеет отдельные условия и не включено в скрипты.

## 10. Разрешения и работа в фоне

```powershell
adb -s $S shell dumpsys package $Pkg
adb -s $S shell pm list permissions -g -d

# Только заявленные приложением runtime-разрешения:
adb -s $S shell pm grant --user 0 $Pkg android.permission.RECORD_AUDIO
adb -s $S shell pm revoke --user 0 $Pkg android.permission.RECORD_AUDIO

# AppOps: сначала посмотреть текущее состояние:
adb -s $S shell cmd appops get --user 0 $Pkg

# Примеры специальных операций, если прошивка разрешает:
adb -s $S shell cmd appops set --user 0 $Pkg SYSTEM_ALERT_WINDOW allow
adb -s $S shell cmd appops set --user 0 $Pkg GET_USAGE_STATS allow
adb -s $S shell cmd appops set --user 0 $Pkg SYSTEM_ALERT_WINDOW default
adb -s $S shell cmd appops set --user 0 $Pkg GET_USAGE_STATS default

# Список исключений Doze и добавление/удаление своего пакета:
adb -s $S shell dumpsys deviceidle whitelist
adb -s $S shell dumpsys deviceidle whitelist +com.example.player
adb -s $S shell dumpsys deviceidle whitelist -com.example.player

# Состояние фоновых заданий:
adb -s $S shell dumpsys jobscheduler
adb -s $S shell am get-standby-bucket $Pkg
```

`pm grant` не выдаёт произвольные signature/privileged permissions. Исключение Doze не гарантирует автозапуск и не отменяет все ограничения фоновой работы или энергосбережение OEM. `default` в AppOps возвращает политику по умолчанию; если ранее было другое значение, восстановите именно его.

## 11. Нажатия, ввод и сенсор

```powershell
adb -s $S shell input keyevent KEYCODE_HOME
adb -s $S shell input keyevent KEYCODE_BACK
adb -s $S shell input keyevent KEYCODE_APP_SWITCH
adb -s $S shell input keyevent KEYCODE_ENTER
adb -s $S shell input keyevent KEYCODE_DPAD_UP
adb -s $S shell input keyevent KEYCODE_DPAD_DOWN
adb -s $S shell input keyevent KEYCODE_DPAD_CENTER
adb -s $S shell input keyevent KEYCODE_MENU

# Координаты в текущей области ввода с учётом ориентации:
adb -s $S shell input tap 1000 500
adb -s $S shell input swipe 500 1500 500 300 700
# Долгое нажатие в одной точке:
adb -s $S shell input swipe 1000 500 1000 500 1200

# Простой ASCII-текст; %s обычно означает пробел:
adb -s $S shell input text 'Hello%sworld'

# Если input help поддерживает -d:
adb -s $S shell input -d 1 tap 100 100

# Диагностика ввода:
adb -s $S shell dumpsys input
adb -s $S shell getevent -pl
# Поток событий; остановить Ctrl+C, доступ может требовать root:
adb -s $S shell getevent -lt

# Показ касаний и траектории; 0 выключает:
adb -s $S shell settings --user current put system show_touches 1
adb -s $S shell settings --user current put system pointer_location 1
```

`input text` не является универсальным вводом кириллицы и специальных символов. Для них обычно требуется подходящая IME/приложение. Поведение команд ввода: [InputShellCommand AOSP](https://android.googlesource.com/platform/frameworks/base/+/master/services/core/java/com/android/server/input/InputShellCommand.java).

```powershell
adb -s $S shell ime list -s
adb -s $S shell settings --user current get secure default_input_method
# Только для реально установленной IME:
adb -s $S shell ime set com.example.keyboard/.InputMethodService
```

## 12. Файлы, скриншоты и запись видео

```powershell
adb -s $S shell ls -lah /sdcard/Download
adb -s $S shell mkdir -p /sdcard/Movies/Panel
adb -s $S push 'C:\Video\demo.mp4' '/sdcard/Movies/Panel/demo.mp4'
adb -s $S pull '/sdcard/Movies/Panel/demo.mp4' '.\demo.mp4'
adb -s $S shell cat /proc/version
adb -s $S shell df -h
```

Без root приватные данные чужих приложений обычно недоступны. `run-as com.example.debugapp ...` работает только для подходящих отладочных приложений, а не для любого установленного APK.

### Скриншот: совместимо с PowerShell 5.1 и 7

```powershell
adb -s $S shell screencap -p /sdcard/panel-screen.png
adb -s $S pull /sdcard/panel-screen.png .\panel-screen.png
adb -s $S shell rm /sdcard/panel-screen.png
```

Так бинарный PNG не проходит через текстовый pipeline PowerShell. Однострочный `adb exec-out screencap -p > screen.png` нормально сохраняет байты в PowerShell 7.4+, но в Windows PowerShell 5.1/старых PowerShell может испортить файл: [изменение перенаправления в PowerShell](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_redirection#redirecting-output-from-native-commands).

### Видео экрана

```powershell
adb -s $S shell screenrecord --size 1920x1080 --bit-rate 12000000 --time-limit 30 /sdcard/panel-record.mp4
adb -s $S pull /sdcard/panel-record.mp4 .\panel-record.mp4
adb -s $S shell rm /sdcard/panel-record.mp4
adb -s $S shell screenrecord --help
```

Обычный `screenrecord` не пишет звук. 4K-запись доступна не на всех кодировщиках; при ошибке уменьшите размер, сохранив пропорции и ориентацию. Защищённое видео/secure-окна могут быть чёрными на записи. Синтаксис захвата: [Android: screenrecord](https://developer.android.com/tools/adb#screenrecord).

### Скопировать APK приложения

```powershell
adb -s $S shell pm path $Pkg
# Затем подставить каждый реальный путь из вывода:
adb -s $S pull '/data/app/REAL_PATH/base.apk' '.\base.apk'
```

Для split-приложения одного `base.apk` может быть недостаточно. Копирование APK не является резервным копированием пользовательских данных. Старый `adb backup` на новых Android ограничен/удалён и не подходит как универсальный способ полного бэкапа.

## 13. Логи и диагностика

```powershell
# Поток логов, Ctrl+C для остановки:
adb -s $S logcat -v threadtime

# Снимок доступных журналов:
adb -s $S logcat -d -b all -v threadtime | Set-Content -Encoding UTF8 .\logcat.txt
adb -s $S logcat -d -b crash | Set-Content -Encoding UTF8 .\crash.txt

# Только ошибки; кавычки сохраняют *:
adb -s $S logcat '*:E'

# Только процесс конкретного приложения; PID меняется после перезапуска:
$AppProcessId = (adb -s $S shell pidof -s $Pkg).Trim()
adb -s $S logcat --pid=$AppProcessId -v threadtime

# Очистить доступные кольцевые журналы — старые записи исчезнут:
adb -s $S logcat -c

# Службы и конкретные дампы:
adb -s $S shell dumpsys -l
adb -s $S shell dumpsys -t 10 display
adb -s $S shell dumpsys window
adb -s $S shell dumpsys activity activities
adb -s $S shell dumpsys activity services $Pkg
adb -s $S shell dumpsys meminfo $Pkg
adb -s $S shell dumpsys gfxinfo $Pkg framestats

# Большой отчёт, может собираться несколько минут:
adb -s $S bugreport '.\panel-bugreport.zip'
```

Синтаксис и доступные поля дампов: [dumpsys](https://developer.android.com/tools/dumpsys). Логи и bugreport могут содержать адреса сети, идентификаторы и данные приложений; учитывайте это при передаче отчёта.

## 14. CPU, память, хранилище и температура

```powershell
adb -s $S shell cat /proc/cpuinfo
adb -s $S shell cat /proc/meminfo
adb -s $S shell dumpsys cpuinfo
adb -s $S shell dumpsys meminfo
adb -s $S shell top -b -n 1
adb -s $S shell ps -A
adb -s $S shell df -h
adb -s $S shell du -h /sdcard/Movies
adb -s $S shell dumpsys diskstats
adb -s $S shell dumpsys thermalservice
adb -s $S shell dumpsys battery
adb -s $S shell dumpsys power
```

Датчики и доступ к sysfs зависят от платы:

```powershell
adb -s $S shell ls /sys/class/thermal
adb -s $S shell cat /sys/class/thermal/thermal_zone0/type
adb -s $S shell cat /sys/class/thermal/thermal_zone0/temp
adb -s $S shell cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq
```

`thermal_zone0` не обязательно CPU. Температура часто в тысячных долях °C, частота часто в кГц, но единицы проверяются для конкретного драйвера. Отказ чтения на production-прошивке нормален.

## 15. Wi-Fi, Ethernet и сеть

```powershell
adb -s $S shell ip addr
adb -s $S shell ip -4 addr
adb -s $S shell ip route
adb -s $S shell ip -6 route
adb -s $S shell dumpsys connectivity
adb -s $S shell dumpsys wifi
adb -s $S shell dumpsys ethernet
adb -s $S shell cmd wifi status
adb -s $S shell cmd wifi help
adb -s $S shell ping -c 4 192.168.1.1
adb -s $S shell ping -c 4 example.com
adb -s $S shell ss -tun
```

Не все Android-сборки содержат `ss` и одинаковый `cmd wifi`. Настройку статического Ethernet-IP обычно удобнее делать в меню OEM; универсальной переносимой команды для всех панелей нет. Старые `net.dns1`/`net.dns2` не являются надёжным источником текущего DNS на новых Android.

```powershell
# Переключение Wi-Fi может оборвать текущий сетевой ADB-сеанс:
adb -s $S shell svc wifi enable
adb -s $S shell svc wifi disable

# Посмотреть прокси, не меняя его:
adb -s $S shell settings get global http_proxy
adb -s $S shell settings get global global_http_proxy_host
adb -s $S shell settings get global global_http_proxy_port
```

Проброс портов без изменения IP панели:

```powershell
# ПК localhost:8080 → порт 8080 панели:
adb -s $S forward tcp:8080 tcp:8080
adb forward --list
adb -s $S forward --remove tcp:8080

# Панель localhost:8080 → порт 8080 ПК:
adb -s $S reverse tcp:8080 tcp:8080
adb -s $S reverse --list
adb -s $S reverse --remove tcp:8080
```

Например, `reverse` позволяет приложению на панели обратиться к тестовому серверу ПК через `http://127.0.0.1:8080`, если приложение разрешает такой сетевой запрос. Синтаксис: [ADB networking](https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/docs/user/adb.1.md#networking).

## 16. Звук, время, WebView и системные свойства

### Звук и медиасистема

```powershell
adb -s $S shell dumpsys audio
adb -s $S shell dumpsys media.audio_flinger
adb -s $S shell dumpsys media_session
adb -s $S shell dumpsys media.codec
adb -s $S shell dumpsys hdmi_control
adb -s $S shell input keyevent KEYCODE_VOLUME_UP
adb -s $S shell input keyevent KEYCODE_VOLUME_DOWN
adb -s $S shell input keyevent KEYCODE_VOLUME_MUTE
adb -s $S shell input keyevent KEYCODE_MEDIA_PLAY_PAUSE

# На системах, где есть media volume; сначала help:
adb -s $S shell media volume --help
adb -s $S shell media volume --stream 3 --get
adb -s $S shell media volume --stream 3 --set 8
```

`3` — музыкальный аудиопоток. Допустимая шкала громкости зависит от прошивки; `8` — пример. HDMI passthrough/CEC может направлять регулировку на внешний усилитель, а не на локальную громкость.

### Время и часовой пояс

```powershell
adb -s $S shell date
adb -s $S shell getprop persist.sys.timezone
adb -s $S shell settings get global auto_time
adb -s $S shell settings get global auto_time_zone
adb -s $S shell cmd time_detector help
adb -s $S shell cmd time_zone_detector help
adb -s $S shell am start -a android.settings.DATE_SETTINGS
```

Ручная установка времени через `date` часто требует дополнительных прав. Для часового пояса используйте системное меню или команды из `help` вашей версии; произвольная запись свойства может не обновить все службы.

### WebView

```powershell
adb -s $S shell dumpsys webviewupdate
adb -s $S shell cmd webviewupdate help
adb -s $S shell pm list packages webview
```

Особенно полезно, если панель показывает HTML/SVG, а интерфейс отображается неверно. Наличие APK ещё не означает, что именно он выбран текущим WebView provider.

### Все Settings и свойства

```powershell
adb -s $S shell settings --user current list system
adb -s $S shell settings --user current list secure
adb -s $S shell settings list global
adb -s $S shell getprop
```

Шаблон: `settings [--user ID] get|put|delete NAMESPACE KEY [VALUE]`. Читайте исходное значение перед изменением. Если ключ отсутствовал и `get` вернул `null`, возврат обычно делается через `settings delete`, а не `settings put ... null`. Ключи и значения могут быть специфичными для OEM; успешная запись неизвестного ключа не подтверждает, что система его использует. Команды: [SettingsService AOSP](https://android.googlesource.com/platform/frameworks/base/+/master/packages/SettingsProvider/src/com/android/providers/settings/SettingsService.java).

`getprop` читает системные свойства; `setprop` не является универсальным интерфейсом настройки. `ro.*` обычно доступны только для чтения; `persist.*` могут сохраняться после перезагрузки, но запись ограничивается SELinux и правами. Не переносите свойства HDMI/rotation от другой платы без проверки её документации.

## 17. Перезагрузка и root

```powershell
adb -s $S reboot
adb -s $S wait-for-device
# После появления ADB проверить готовность Android:
adb -s $S shell getprop sys.boot_completed

# Специальные режимы, только при наличии задачи и поддержки устройства:
adb -s $S reboot recovery
adb -s $S reboot bootloader
```

`wait-for-device` ждёт транспорт ADB, а не завершение загрузки Android. Для TCP после перезагрузки может понадобиться заново включить/подключить сетевую отладку. Команды recovery/bootloader прерывают обычную работу панели; способ выхода зависит от платы.

```powershell
# Кто выполняет команды:
adb -s $S shell id

# На userdebug/eng или специальных инженерных прошивках:
adb -s $S root
adb -s $S shell id
adb -s $S unroot

# Если root уже предоставлен установленным su:
adb -s $S shell su -c id
```

`adb root` не получает root на штатной защищённой прошивке: обычно вернётся `adbd cannot run as root in production builds`. Root-менеджер может запросить подтверждение на панели. `dmesg`, некоторые sysfs/procfs и приватные данные без root могут быть недоступны. Разблокировка загрузчика и прошивка не относятся к обычной настройке ADB и в этот набор не входят.

## 18. Как найти остальные команды

Полного одинакового списка для всех Android-панелей нет. На конкретной панели встроенная справка точнее списка из Интернета:

```powershell
adb help
adb -s $S shell cmd -l
adb -s $S shell dumpsys -l
adb -s $S shell service list
adb -s $S shell toybox --long

adb -s $S shell wm help
adb -s $S shell am help
adb -s $S shell pm help
adb -s $S shell settings help
adb -s $S shell cmd package help
adb -s $S shell cmd display help
adb -s $S shell cmd window help
adb -s $S shell cmd activity help
adb -s $S shell cmd appops help
adb -s $S shell cmd power help
adb -s $S shell cmd wifi help
adb -s $S shell cmd connectivity help
adb -s $S shell cmd netpolicy help
adb -s $S shell cmd deviceidle help
adb -s $S shell cmd jobscheduler help
adb -s $S shell cmd notification help
adb -s $S shell cmd statusbar help
adb -s $S shell cmd audio help
adb -s $S shell cmd bluetooth_manager help
adb -s $S shell cmd overlay help
adb -s $S shell cmd role help
adb -s $S shell cmd user help
adb -s $S shell cmd device_policy help
adb -s $S shell cmd webviewupdate help
adb -s $S shell logcat --help
adb -s $S shell screenrecord --help
adb -s $S shell input help
```

Отсутствующая служба/команда здесь — нормальная особенность версии. `service call ...` с числовыми кодами из чужих инструкций непереносим: номера Binder-вызовов меняются; лучше использовать `cmd`, `settings`, документированный OEM API.

## 19. Готовые скрипты

Все `.ps1` держите вместе с `Common.ps1`. Требуются Windows PowerShell 5.1 либо PowerShell 7 и доступный `adb.exe`. Сторонних PowerShell-модулей и Python не требуется.

Откройте PowerShell в распакованной папке. Если Windows блокирует ваши локальные скрипты, можно разрешить их только текущему процессу:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
$S = '192.168.1.50:5555'   # Или USB serial
```

При корпоративной Group Policy процессная настройка может быть недоступна; системную политику скрипты не меняют.

### Panel-Display.ps1

```powershell
.\Panel-Display.ps1 -Action Info -Serial $S
.\Panel-Display.ps1 -Action Save -Serial $S -StatePath '.\original-display.json'
.\Panel-Display.ps1 -Action Test -Serial $S -Size 1920x1080 -Density 160 -Seconds 30
.\Panel-Display.ps1 -Action Apply -Serial $S -Size 3840x2160 -Density 320
.\Panel-Display.ps1 -Action Restore -Serial $S -StatePath '.\original-display.json'
.\Panel-Display.ps1 -Action Reset -Serial $S
```

`Save/Apply/Test/Reset` создают JSON до изменения. Существующий файл снимка не перезаписывается. При ошибке изменения выполняется попытка вернуть оба прежних параметра. `Test` всегда возвращает прежние значения после таймера; чтобы оставить результат, отдельно выполните `Apply`. После применения и возврата проверяется фактический ответ `wm`.

### Export-Apps.ps1

```powershell
.\Export-Apps.ps1 -Serial $S
.\Export-Apps.ps1 -Serial $S -UserId 0 -OutDir '.\apps-panel-01'
.\Export-Apps.ps1 -Serial $S -Detailed -OutDir '.\apps-panel-detailed'
```

Результат: `apps.csv`, `apps.json`, исходные списки, launcher/TV-активности и метаданные. По умолчанию используется текущий Android-пользователь; `-Detailed` дополнительно читает версии/SDK и сохраняет `dumpsys package` каждого пакета, поэтому работает дольше. CSV содержит package names; это полный список установленных пакетов выбранного пользователя, включая системные и отключённые. Список launcher-активностей не является полным манифестом.

### Start-PanelApp.ps1

```powershell
.\Start-PanelApp.ps1 -Serial $S -Package 'com.example.player'
.\Start-PanelApp.ps1 -Serial $S -Package 'com.example.player' -PreferTv
.\Start-PanelApp.ps1 -Serial $S -Component 'com.example.player/.MainActivity'
.\Start-PanelApp.ps1 -Serial $S -Component 'com.example.player/.MainActivity' -DisplayId 1
```

Сам определяет обычную либо TV launcher-активность и вызывает `am start -W`. Для внутренней активности укажите `-Component`; правила доступа Android продолжают действовать.

### Collect-PanelInfo.ps1

```powershell
.\Collect-PanelInfo.ps1 -Serial $S
.\Collect-PanelInfo.ps1 -Serial $S -Screenshot -OutDir '.\panel-diagnostics'
.\Collect-PanelInfo.ps1 -Serial $S -Screenshot -Bugreport -OutDir '.\panel-full-report'
```

Собирает свойства, экран, Settings, пакеты, сеть, службы, питание, CPU/RAM, WebView, HDMI и последние 1500 строк logcat. Настройки не изменяет. `-Screenshot` временно создаёт PNG на общей памяти панели, копирует и удаляет его; защищённый контент может быть недоступен. `-Bugreport` создаёт штатный Android bugreport и может выполняться несколько минут. Отсутствие службы/доступа сохраняется в соответствующем TXT; остальные данные продолжают собираться. Проверяйте и содержимое файлов, и `commands.csv`: некоторые OEM возвращают текст ошибки с кодом выхода 0.

Общие параметры:

```powershell
# Если adb не в PATH:
.\Panel-Display.ps1 -Action Info -AdbPath 'C:\ADB\adb.exe' -Serial $S
```

Если `-Serial` не указан, скрипт автоматически выбирает устройство только при наличии ровно одного готового транспорта. Папки результатов по умолчанию создаются в `records` рядом со скриптами, с уникальным временем в имени. Указанная `-OutDir` должна быть новой папкой.

## 20. Типовые ошибки

| Сообщение/симптом | Что проверить |
|---|---|
| `adb` не найден | PATH либо полный путь `C:\ADB\adb.exe`; в текущей папке можно `./adb.exe` |
| Список устройств пуст | Data-кабель, device/OTG-порт, отладка USB, Windows-драйвер |
| `unauthorized` | Разблокировать панель и принять RSA-запрос; при необходимости отозвать USB-авторизации и подключить снова |
| `offline` | Переподключение, кабель/порт, затем перезапуск ADB-сервера |
| `more than one device/emulator` | Указать `-s SERIAL` или `-Serial` в скрипте |
| `connection refused` | На панели не слушается TCP-порт, неправильный порт, режим выключился после reboot |
| Сетевой тайм-аут | IP, маршрут, firewall, изоляция Wi-Fi клиентов/VLAN |
| `adb pair` успешно, но подключения нет | Использовать порт подключения, а не порт сопряжения; проверить `adb mdns services` |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | Подпись установленного APK отличается; обычное обновление с сохранением данных невозможно |
| `INSTALL_FAILED_NO_MATCHING_ABIS` | APK не соответствует CPU ABI панели |
| `INSTALL_FAILED_VERSION_DOWNGRADE` | Более низкий versionCode; `-d` разрешён не во всех случаях |
| `INSTALL_FAILED_MISSING_SPLIT` | Не хватает частей split APK |
| `Permission Denial` / `SecurityException` | Команда/компонент требует иных прав, special access или запрещён политикой OEM |
| `Error type 3`, Activity не существует | Проверить package/component, Android-пользователя и установленную версию |
| После reboot вернулось старое разрешение | OEM переписывает настройку; проверить `wm`, `dumpsys display` и меню производителя |
| Настройки экрана неудобны | `wm size reset`, затем `wm density reset`, либо восстановление JSON |

Перезапуск локального ADB-сервера отключит и другие ADB-сеансы на этом компьютере:

```powershell
adb kill-server
adb start-server
adb devices -l
```

## Проверка набора

В Windows PowerShell 5.1.26100.10248 и PowerShell 7.7.0 прошли по 16 локальных проверок на имитаторе ADB: синтаксис, сохранение, тестовый возврат, восстановление прежних переопределений, откат при частичной ошибке, выбор транспорта, экспорт пакетов, запуск активности и сбор диагностики. Реальная Android-панель при подготовке набора не использовалась; поддержку команд и результат на её прошивке нужно проверить. Подробности — в `VALIDATION_RU.txt`.
