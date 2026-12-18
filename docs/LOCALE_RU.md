# Язык, страна и локаль

Для первого знакомства откройте **Управление → Язык, страна и локаль → Языки, регион и время**. Весь набор команд находится в одноимённом разделе каталога. В примерах замените `SERIAL` на идентификатор из `adb devices -l`. Число `0` обозначает профиль владельца. Текущий профиль можно узнать первой командой.

```powershell
adb -s SERIAL shell am get-current-user
adb -s SERIAL shell am get-config
adb -s SERIAL shell settings --user 0 get system system_locales
adb -s SERIAL shell getprop persist.sys.locale
adb -s SERIAL shell getprop ro.product.locale
```

`am get-config` показывает действующую конфигурацию интерфейса. Свойство `ro.product.locale` задаёт заводское значение. Сохранённые локали пользователя и свойство `persist.sys.locale` могут отличаться. Ответ `null` для ключа Settings означает отсутствие явно записанного значения. Для старых прошивок в каталоге есть свойства `persist.sys.language` и `persist.sys.country`.

## Как изменить язык панели

1. Самый универсальный способ — **Открыть настройки языка Android**. Выберите язык на самой панели. Если на телевизоре нет отдельной страницы, расширение попробует открыть общие настройки.
2. Для прямого изменения выберите **Сменить системный язык и регион**. Задайте локаль или список тегов BCP 47 через запятую. В `ru-RU,en-US` русский идёт первым, английский используется как запасной. Выбранный вариант заменяет список целиком.
3. Чтобы сохранить язык, выберите **Сменить только страну основной локали**. Например, код `HK` меняет `zh-Hant-TW,en-US` на `zh-Hant-HK,en-US`. Совпадающие локали объединяются. Страна здесь определяет региональные предпочтения интерфейса. Страна аккаунта, SIM-карты, радиочастотный регион Wi-Fi и часовой пояс задаются отдельно.
4. Проверьте устройство, профиль, старое и новое значения в окне подтверждения. Смена языка может перезапустить приложения. Расширение сохраняет прежний список и перечитывает активную конфигурацию после запроса. Набор переводов зависит от прошивки и самих приложений.
5. Для отката выберите **Вернуть предыдущие локали**. До десяти последних различных списков хранятся в профиле VS Code для выбранного ADB-идентификатора и Android-пользователя. Если подключение изменилось с USB на IP, выберите прежний транспорт либо укажите список вручную. Перед применением по IP проверьте, что адрес принадлежит нужной панели.

**Не все команды доступны обычному пользователю.** Прямая смена поддерживается с Android 7 при активном пользователе 0. Прошивка должна разрешать вызов системной службы и изменение конфигурации (`CHANGE_CONFIGURATION` и проверка прав записи настроек). Если видите `Permission Denial`, `SecurityException` или сообщение о недоступности службы, откройте меню Android. Для другого профиля сначала переключитесь на него на самой панели.

```powershell
adb -s SERIAL shell am start -W --user current -a android.settings.LOCALE_SETTINGS
adb -s SERIAL shell am start -W --user current -a android.settings.INPUT_METHOD_SETTINGS
adb -s SERIAL shell am start -W --user current -a android.settings.REGIONAL_PREFERENCES_SETTINGS
```

Последнее меню появилось в Android 14. Оно может содержать единицы температуры и первый день недели. На Android TV производитель иногда скрывает эти страницы.

## Язык приложения

В Android 13 и новее проверьте `cmd locale help`. В каталоге используется профиль из **Управление → Приложения → Выбрать Android-пользователя** либо текущий профиль. Замените `com.example.player` настоящим именем пакета.

```powershell
adb -s SERIAL shell cmd locale help
adb -s SERIAL shell cmd locale get-app-locales com.example.player --user 0
adb -s SERIAL shell am start -W --user 0 -a android.settings.APP_LOCALE_SETTINGS -d package:com.example.player
```

Пример установки предпочтительного языка для одного приложения и проверки результата.

```powershell
adb -s SERIAL shell cmd locale set-app-locales com.example.player --user 0 --locales ru-RU,en-US
adb -s SERIAL shell cmd locale get-app-locales com.example.player --user 0
```

Для возврата к системному языку выполните `adb -s SERIAL shell cmd locale set-app-locales com.example.player --user 0` без параметра `--locales`. При проверке ожидается пустой список `[]`. Для возврата к прежнему индивидуальному списку задайте его повторно. Приложение может не иметь перевода на выбранный язык.

## Время и часовой пояс

Формат времени хранится для каждого профиля. Перед изменением проверьте его значение.

```powershell
adb -s SERIAL shell settings --user 0 get system time_12_24
adb -s SERIAL shell getprop persist.sys.timezone
adb -s SERIAL shell settings get global auto_time_zone
adb -s SERIAL shell am start -W --user current -a android.settings.DATE_SETTINGS
```

| Действие | Пример |
|---|---|
| 24 часа | `adb -s SERIAL shell settings --user 0 put system time_12_24 24` |
| 12 часов | `adb -s SERIAL shell settings --user 0 put system time_12_24 12` |
| Формат по локали | `adb -s SERIAL shell settings --user 0 delete system time_12_24` |
| Часовой пояс панели | `adb -s SERIAL shell cmd alarm set-timezone Europe/Moscow` |

Доступ к `cmd alarm set-timezone` зависит от версии и прошивки. Автоматический выбор может изменить пояс снова. Расширение сохраняет режим автоопределения и проверяет значение сразу после запроса. При потере связи подключитесь заново и проверьте фактический результат.

## Модуль локалей

Для прямой смены и восстановления расширение проверяет SHA-256 встроенного `locale-helper.dex`, копирует его во временный файл в `/data/local/tmp`, ставит режим чтения и запускает через `app_process` с правами текущего ADB shell. Перед записью модуль повторно сверяет пользователя и исходные локали. При завершении расширение пытается удалить файл, даже при отмене. Если ADB пропал, временный файл может остаться на панели. Установка APK, вызов `su` и перезагрузка для этого не используются.

Исходник находится в `bridge/LocaleCtl.java`. Пример сборки с JDK 17 и локальным Android SDK.

```powershell
python tools/build_locale.py --java-home 'C:\SDK\jdk' --d8-jar 'C:\SDK\Android\build-tools\35.0.0\lib\d8.jar' --android-jar 'C:\SDK\Android\platforms\android-36\android.jar'
```

Подробности доступны в [документации языков приложений](https://developer.android.com/guide/topics/resources/app-languages), [справочнике экранов Android](https://developer.android.com/reference/android/provider/Settings), а также в исходниках Android для [cmd locale](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/locales/LocaleManagerShellCommand.java) и [обновления конфигурации](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/am/ActivityManagerService.java).
