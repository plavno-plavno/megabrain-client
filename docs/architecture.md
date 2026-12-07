# Архитектура десктоп-клиента

Клиент тонкий: модель, цикл агента и секреты подключений на сервере (megabrain-core и megabrain-cortex). Клиент ведёт диалог с персональным агентом пользователя (`harness/{tenant}/{user}`) через шлюз core, показывает согласования и исполняет локальные файловые инструменты по `device.call`, проверяя каждый вызов сам: сервер считается потенциально скомпрометированным.

## Процессы

| Процесс | Что делает | Чего у него нет |
|---|---|---|
| **main** (`src/main`) | Соединение со шлюзом, токен в хранилище ключей ОС, открытые папки, политика устройства, окна согласования, конвейер `device.call`, раздача интерфейса по схеме `app://ui` с CSP | Разбора недоверенных документов |
| **исполнитель** (`src/executor`, `utilityProcess`) | Файловые операции и извлечение текста из PDF/DOCX/XLSX; повторная проверка пути | Токена, сети, переменных окружения main |
| **renderer** (`renderer`, Next.js статическим экспортом, shadcn/ui, Tailwind v4) | Только интерфейс | Node.js, файловой системы, токена; `sandbox`, `contextIsolation`, CSP без `unsafe-inline` |
| **окно согласования** (renderer со своим preload) | Показывает фактические параметры `approval.request` и принимает решение пользователя | Доступа к диалогу и остальным методам |

Интерфейс отдаётся по собственной схеме `app://ui`, а не с `file://` и не с локального порта. CSP: `default-src 'none'`; скрипты — только из сборки и встроенные скрипты Next.js по хэшам (`renderer/out/csp.json`, считается при сборке скриптом `scripts/csp-hashes.mjs`); стили — только файлы сборки. Навигация за пределы `app://ui`, новые окна и `webview` запрещены; внешние `http(s)`-ссылки открываются в системном браузере.

## Поверхность IPC

Renderer получает объект `window.megabrain` с фиксированным набором методов (`src/preload/preload.ts`). Каждый вызов main проверяет по схеме (`src/shared/ipc.ts`): неизвестный канал и аргументы вне схемы отклоняются, вызовы принимаются только от страниц `app://ui`. Методов чтения файлов, получения токена и произвольной отправки сообщений в шлюз нет. Тест `src/shared/architecture-doc.test.ts` сверяет эту таблицу с кодом.

### window.megabrain

| Метод | Канал | Назначение |
|---|---|---|
| `login` | `session.login` | Начать вход через SSO в системном браузере |
| `logout` | `session.logout` | Выйти: удалить токен, закрыть соединение, прекратить локальные вызовы |
| `getState` | `state.get` | Состояние для интерфейса: сессия, связь, папки, признаки политики |
| `sendMessage` | `dialog.send` | Отправить реплику (`user.message`) |
| `retryMessage` | `dialog.retry` | Повторить неотправленную реплику по действию пользователя |
| `cancelTask` | `task.cancel` | Остановить задачу (`task.cancel`) |
| `pickFolder` | `roots.pick` | Открыть папку: системный диалог открывает main, путь строкой не принимается |
| `closeFolder` | `roots.close` | Закрыть открытую папку |
| `setFilesEnabled` | `files.setEnabled` | Выключатель доступа к файлам |
| `listOperations` | `opslog.list` | Журнал локальных операций |
| `getNotificationSettings` | `settings.getNotifications` | Номер для WhatsApp и предпочитаемый канал из профиля cortex |
| `saveNotificationSettings` | `settings.saveNotifications` | Сохранить их в профиле cortex |
| `openApproval` | `approval.open` | Показать ожидающий запрос согласования в окне согласования |
| `openLink` | `link.open` | Открыть ссылку из диалога во внешнем браузере (только `http`/`https`) |
| `onEvent` | `ui.event` (main → renderer) | Подписка на события диалога и состояния |

### window.megabrainApproval (только окно согласования)

| Метод | Канал | Назначение |
|---|---|---|
| `current` | `approval.current` | Фактические параметры показанного запроса |
| `decide` | `approval.decide` | Решение пользователя: разрешить или отклонить |
| `onChange` | `approval.changed` (main → окно) | Очередь запросов изменилась: показать следующий или закрыться |

## Исполнитель

main и исполнитель обмениваются сообщениями `src/shared/executor-protocol.ts`. Исполнитель запускается без переменных окружения main; при его сбое main получает ошибку по всем ожидающим вызовам и запускает исполнитель заново.

## Разработка на Linux

На Ubuntu 24 и новее Chromium-песочнице нужны user namespaces, которые ОС разрешает только `chrome-sandbox` с setuid. Для локального запуска и e2e-тестов без прав root песочница ОС выключается переменной `ELECTRON_DISABLE_SANDBOX=1`, её ставит `test/e2e/app.ts`. Изоляция renderer'а на уровне Electron (`sandbox`, `contextIsolation`, CSP) при этом сохраняется. Проверка с песочницей ОС: `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox`, затем `MB_KEEP_OS_SANDBOX=1 pnpm e2e`. Собранный пакет `.deb` выставляет setuid при установке.
