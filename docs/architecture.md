# Архитектура десктоп-клиента

Клиент тонкий: модель, цикл агента и секреты подключений на сервере (megabrain-core и megabrain-cortex). Клиент ведёт диалог с персональным агентом пользователя (`harness/{tenant}/{user}`) и тредами совместных пространств (`thread/{tenant}/{spaceId}/{threadId}`) через шлюз core, показывает согласования и исполняет локальные файловые инструменты по `device.call`, проверяя каждый вызов сам: сервер считается потенциально скомпрометированным. Локальные папки (`roots`) и файловые инструменты `fs.*` полностью изолированы от совместных пространств и никогда не передаются в их контекст.

## Процессы

| Процесс | Что делает | Чего у него нет |
|---|---|---|
| **main** (`src/main`) | Соединение со шлюзом, токен в хранилище ключей ОС, открытые папки, политика устройства, окна согласования, конвейер `device.call`, раздача интерфейса по схеме `app://ui` с CSP, ограниченный разбор/компиляция `.docx` в `DocBlueprint` v1 (лимит 10 МБ и защита от ZIP-бомб) | Исполнения кода документов и передачи сырых байт ZIP/XML в renderer |
| **исполнитель** (`src/executor`, `utilityProcess`) | Файловые операции и извлечение текста из PDF/DOCX/XLSX; повторная проверка пути | Токена, сети, переменных окружения main |
| **renderer** (`renderer`, Next.js статическим экспортом, shadcn/ui, Tailwind v4) | Только интерфейс | Node.js, файловой системы, токена; `sandbox`, `contextIsolation`, CSP без `unsafe-inline` |
| **окно согласования** (renderer со своим preload) | Показывает фактические параметры `approval.request` и принимает решение пользователя | Доступа к диалогу и остальным методам |
| **предпросмотр HTML** (`WebContentsView`, схема `agent-page://<previewId>`) | Отрисовывает автономные HTML-артефакты и HTML-файлы пространства в правой 60% сплит-панели без `<iframe>` | Сети (`webRequest` + строгая ответная CSP), персистентного хранилища, Node.js, `window.megabrain` и IPC главного окна (`page-preview-preload.ts` не вызывает `contextBridge`) |

Интерфейс отдаётся по собственной схеме `app://ui`, а не с `file://` и не с локального порта. CSP: `default-src 'none'`; скрипты — только из сборки и встроенные скрипты Next.js по хэшам (`renderer/out/csp.json`, считается при сборке скриптом `scripts/csp-hashes.mjs`); стили — только файлы сборки. Навигация за пределы `app://ui`, новые окна и `webview` запрещены; внешние `http(s)`-ссылки открываются в системном браузере.

## Поверхность IPC

Renderer получает объект `window.megabrain` с фиксированным набором методов (`src/preload/preload.ts`). Каждый вызов main проверяет по схеме (`src/shared/ipc.ts`): неизвестный канал и аргументы вне схемы отклоняются, вызовы принимаются только от страниц `app://ui`. Методов чтения файлов, получения токена и произвольной отправки сообщений в шлюз нет. Тест `src/shared/architecture-doc.test.ts` сверяет эту таблицу с кодом.

### window.megabrain

| Метод | Канал | Назначение |
|---|---|---|
| `lockState` | `lock.state` | Статус блокировки, интервал и срок ожидания следующей попытки |
| `lockNow` | `lock.now` | Заблокировать настроенное рабочее место |
| `unlock` | `lock.unlock` | Проверить локальный пароль в основном процессе |
| `setLock` | `lock.setup` | Настроить пароль и интервал для текущего пользователя на устройстве |
| `onLock` | `lock.changed` (main → renderer) | Изменения блокировки |
| `login` | `session.login` | Начать вход через SSO в системном браузере |
| `logout` | `session.logout` | Выйти: удалить токен, закрыть соединение, прекратить локальные вызовы |
| `getState` | `state.get` | Состояние для интерфейса: сессия, связь, папки, признаки политики |
| `sendMessage` | `dialog.send` | Отправить реплику (`user.message`) в личный диалог или в тред пространства |
| `retryMessage` | `dialog.retry` | Повторить неотправленную реплику по действию пользователя |
| `listSpace` | `space.list` | Файлы раздела пространства на платформе (`inbox/`, `docs/`, `artifacts/`); `.derived/` не виден |
| `attachFiles` | `space.attachPick` | Приложить файлы в личное или совместное пространство |
| `attachDropped` | `space.attachPaths` | Приложить перетащенные или вставленные файлы: путь берёт preload (`webUtils.getPathForFile`) или байты через `space.attachBuffers`, renderer пути не задаёт |
| `openSpaceFile` | `space.open` | Скачать файл пространства во временный каталог и открыть; исполняемые типы только сохраняются |
| `readSpaceMarkdown` | `space.readMarkdown` | Скачать и декодировать Markdown-файл (`.md`) пространства для предпросмотра в приложении |
| `readSpacePreview` | `space.readPreview` | Показать справа растровое изображение или текст из PDF, DOCX или XLSX. Файлы до 10 МБ, только чтение. Исполнитель извлекает текст, после чего клиент удаляет временную копию |
| `readSpaceBlocks` | `space.readBlocks` | Получить постраничные структурные блоки документа (PDF/изображения, включая расшаренные контексты и снимки) для встроенного предпросмотра с цитатами без кэширования на диск |
| `readSpaceTable` | `space.readTable` | Получить листы, колонки и строки таблицы (`.xlsx`, `.csv`, `.tsv`, до 500 строк на лист, включая расшаренные контексты и снимки) для встроенного табличного предпросмотра без передачи сырых бинарников в renderer |
| `listContexts` | `contexts.list` | Список именованных контекстов личного пространства или Space (включая входящие расшаренные) |
| `getActiveContexts` | `contexts.active` | Список активных контекстов для строки `<ContextBar>` текущего чата или треда Space |
| `getContext` | `contexts.get` | Полные сведения, состав участников и активные шаринги именованного контекста |
| `createContext` | `contexts.create` | Создать именованный контекст в личном пространстве или Space |
| `updateContext` | `contexts.update` | Переименовать, обновить описание или архивировать именованный контекст |
| `addContextMembers` | `contexts.addMembers` | Добавить ссылки на файлы, треды или вложенные контексты в именованный контекст |
| `removeContextMember` | `contexts.removeMember` | Убрать ссылку на источник из именованного контекста без удаления исходного файла |
| `shareContext` | `contexts.share` | Расшарить именованный контекст в Space, тред, личный чат или пользователю (`live` или `snapshot`) |
| `revokeContextShare` | `contexts.revokeShare` | Мгновенно отозвать активный доступ к расшаренному контексту |
| `readSpaceText` | `space.readText` | Скачать и декодировать текстовый или кодовый файл пространства для редактора и предпросмотра |
| `writeSpaceText` | `space.writeText` | Сохранить изменённый текстовый или кодовый файл в пространство новой версией |
| `saveSpaceFile` | `space.save` | Сохранить файл пространства в место, выбранное в системном диалоге |
| `deleteSpaceFile` | `space.delete` | Удалить файл пространства после подтверждения пользователя; прежние версии остаются на сервере |
| `listConversations` | `conversations.list` | Диалоги пользователя: текущий и прежние, новые сверху |
| `switchConversation` | `conversations.switch` | Начать новый диалог или вернуться к прежнему; лента заменяется текстом диалога с сервера |
| `listSpaces` | `spaces.list` | Список доступных совместных пространств пользователя |
| `getSpace` | `spaces.get` | Детали совместного пространства, ростер и список участников |
| `createSpace` | `spaces.create` | Создать совместное пространство |
| `listSpaceMembers` | `spaces.members.list` | Список участников совместного пространства и их ролей |
| `addSpaceMember` | `spaces.members.add` | Добавить участника в совместное пространство |
| `updateSpaceMemberRole` | `spaces.members.updateRole` | Изменить роль участника совместного пространства |
| `removeSpaceMember` | `spaces.members.remove` | Удалить участника из совместного пространства |
| `getSpaceRoster` | `spaces.roster.get` | Ростер подключённых агентов и MCP-соединений пространства |
| `listSpaceDirectory` | `spaces.directory` | Каталог отделов и активных сотрудников для приглашения в пространство |
| `listThreads` | `threads.list` | Список тредов совместного пространства |
| `createThread` | `threads.create` | Создать тред в совместном пространстве |
| `openThread` | `threads.open` | Открыть тред пространства и подписаться на его поток (`space.subscribe`) |
| `closeThread` | `threads.close` | Закрыть подписку на поток треда (`space.unsubscribe`) |
| `deleteThread` | `threads.delete` | Удалить (архивировать) тред совместного пространства и отменить его активные запуски |
| `syncUnread` | `spaces.unreadSync` | Синхронизировать актуальные счётчики непрочитанных сообщений и `@упоминаний` по всем пространствам |
| `markThreadRead` | `threads.markRead` | Отметить тред прочитанным до `seq` и обновить `Top-2 Watermark` |
| `listThreadReaders` | `threads.readers` | Получить список участников, прочитавших сообщение треда не ниже указанного `seq` |
| `setThreadNotifyMode` | `threads.setNotifyMode` | Переключить режим уведомлений треда (`all`, `mentions`, `muted`) |
| `setActiveView` | `ui.setActiveView` | Сообщить main-процессу текущий экран, открытый Space/тред и фокус окна |
| `pinArtifact` | `artifacts.pin` | Закрепить или открепить итоговый артефакт в пространстве |
| `cancelTask` | `task.cancel` | Остановить задачу (`task.cancel`) |
| `listRecurring` | `recurring.list` | Личные поручения, область контекста, история и расход |
| `controlRecurring` | `recurring.control` | Пауза, продолжение, отмена, перезапуск и подтверждение текущей версии |
| `pickFolder` | `roots.pick` | Открыть папку: системный диалог открывает main, путь строкой не принимается |
| `closeFolder` | `roots.close` | Закрыть открытую папку |
| `setFilesEnabled` | `files.setEnabled` | Выключатель доступа к файлам |
| `listOperations` | `opslog.list` | Журнал локальных операций |
| `getNotificationSettings` | `settings.getNotifications` | Номер для WhatsApp и предпочитаемый канал из профиля cortex |
| `saveNotificationSettings` | `settings.saveNotifications` | Сохранить канал в профиле cortex (номер — только через подтверждение кодом) |
| `connectMailbox` | `settings.connectMailbox` | Начать подключение ящика Gmail или Outlook: адрес входа открывается в системном браузере |
| `disconnectMailbox` | `settings.disconnectMailbox` | Отключить ящик |
| `startPhoneVerification` | `settings.startPhoneVerification` | Запросить код подтверждения номера в WhatsApp |
| `confirmPhone` | `settings.confirmPhone` | Подтвердить номер кодом |
| `removePhone` | `settings.removePhone` | Удалить номер |
| `requestTestNotification` | `settings.testNotification` | Пробное уведомление по настроенному каналу |
| `setLanguage` | `settings.setLanguage` | Сохраняет язык пользователя через `PUT /api/v1/me/settings`. После подтверждения Cortex обновляет окна клиента. |
| `getLanguage` | `settings.getLanguage` | Язык интерфейса `{language, rtl}`: из профиля cortex, до входа — последний известный или язык ОС; смена приходит событием `language` |
| `openApproval` | `approval.open` | Показать ожидающий запрос согласования в окне согласования |
| `openLink` | `link.open` | Открыть ссылку из диалога во внешнем браузере (только `http`/`https`) |
| `openPagePreview` | `pagePreview.open` | Скачать HTML (до 10 МБ), проверить SHA-256 и открыть изолированный `WebContentsView` по схеме `agent-page://` |
| `setPagePreviewBounds` | `pagePreview.setBounds` | Синхронизировать DIP-границы нативного `WebContentsView` с правой 60% сплит-панелью |
| `setPagePreviewVisible` | `pagePreview.setVisible` | Скрыть или показать нативный слой HTML-предпросмотра при смене режима или открытии модального окна |
| `reloadPagePreview` | `pagePreview.reload` | Пересоздать изолированную сессию HTML-предпросмотра из верифицированных байт в памяти после сбоя |
| `focusPagePreview` | `pagePreview.focus` | Передать клавиатурный фокус внутрь активного `WebContentsView` |
| `closePagePreview` | `pagePreview.close` | Закрыть активный `WebContentsView`, освободить сессию и буфер HTML |
| `readPageSource` | `pagePreview.readSource` | Получить UTF-8 исходник HTML (до 10 МБ) для редактора «Код» |
| `readPageReport` | `pagePreview.readReport` | Скачать (до 2 МБ) и провалидировать сопроводительный отчёт проверки `.report.json` |
| `openPageInBrowser` | `pagePreview.openInBrowser` | После явного подтверждения (`confirmed: true`) записать временную `.html`-копию и открыть её в системном браузере |
| `readPageThumbnail` | `pagePreview.readThumbnail` | Скачать растровую миниатюру прогресса (PNG/JPEG/WebP до 512 КБ, без SVG) и вернуть `data:` URI |
| `searchWorkspace` | `search.query` | Выполнить серверный полнотекстовый поиск по рабочему пространству через шлюз (`search.query` / `search.results`) без кэширования на диск |
| `getSearchContext` | `search.context` | Загрузить окно исторических сообщений вокруг целевого сообщения (`search.context` / `search.context.result`) для режима просмотра истории |
| `readDocx` | `files.readDocx` | Скачать `.docx` в main (до 10 МБ с защитой от ZIP-бомб) и разобрать в Zod-валидированный `DocBlueprint` v1 (`lossless` / `imported`) |
| `writeDocx` | `files.writeDocx` | Скомпилировать `DocBlueprint` v1 в `.docx` в main (до 10 МБ) и сохранить через `files.write` (`encoding: "base64"`, опциональный `expectedSha256`) |
| `createDocx` | `files.createDocx` | Создать новый документ Word `docs/<safe-slug>.docx` по стартовому шаблону в main и вернуть `DocBlueprint` и `sha256` |
| `getQuotas` | `quotas.get` | Получить снимок возобновляемых квот токенов пользователя из Cortex (`GET /api/v1/me/quotas`) |
| `onEvent` | `ui.event` (main → renderer) | Подписка на события диалога и состояния |

### window.megabrainApproval (только окно согласования)

| Метод | Канал | Назначение |
|---|---|---|
| `current` | `approval.current` | Фактические параметры показанного запроса |
| `decide` | `approval.decide` | Решение пользователя: разрешить или отклонить |
| `language` | `approval.language` | Язык интерфейса (тот же, что у главного окна) |
| `onChange` | `approval.changed` (main → окно) | Очередь запросов изменилась или сменился язык: показать следующий запрос или закрыться |

## Языки интерфейса

Девять языков: `ru` (исходный, по умолчанию), `en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`; `ar` и `ur` — справа налево (`<html dir="rtl">`, в вёрстке — логические классы `ms-/me-/ps-/pe-/start-/end-`). Переводы — только на клиенте, серверы присылают коды. Ключ перевода — русская строка из кода, подстановки `{имя}`, строка без перевода показывается по-русски. Словари — `renderer/lib/i18n/<язык>.json`: renderer грузит словарь выбранного языка отдельным файлом (`useT()`, `useI18n()`), main встраивает те же словари в сборку и переводит свои строки (уведомления ОС, системные диалоги, заголовки окон) через `tr()` из `src/main/i18n.ts`. Причины выхода и ошибки, которые main передаёт окну, остаются русскими и переводятся в renderer'е. Язык выбирает main (`src/main/language.ts`): профиль пользователя в cortex (`GET /api/v1/me/settings`, при входе и при возврате в окно не чаще раза в минуту), до входа или без связи — последний известный (`language.json` в профиле приложения), иначе язык ОС, иначе русский. Не переводятся тексты для модели и сервера: результаты инструментов, конвейер устройства, протокол, журналы. Список ключей и полнота словарей — `pnpm i18n:keys` (`--check` для CI).

## Исполнитель

main и исполнитель обмениваются сообщениями `src/shared/executor-protocol.ts`. Исполнитель запускается без переменных окружения main; при его сбое main получает ошибку по всем ожидающим вызовам и запускает исполнитель заново.

## Разработка на Linux

На Ubuntu 24 и новее Chromium-песочнице нужны user namespaces, которые ОС разрешает только `chrome-sandbox` с setuid. Для локального запуска и e2e-тестов без прав root песочница ОС выключается переменной `ELECTRON_DISABLE_SANDBOX=1`, её ставит `test/e2e/app.ts`. Изоляция renderer'а на уровне Electron (`sandbox`, `contextIsolation`, CSP) при этом сохраняется. Проверка с песочницей ОС: `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox`, затем `MB_KEEP_OS_SANDBOX=1 pnpm e2e`. Собранный пакет `.deb` выставляет setuid при установке.

## Модель угроз клиента этапа 1

Что защищаем: сессионный токен устройства; файлы пользователя за пределами открытых папок и из закрытого списка; решение пользователя о согласовании; содержимое, которое уходит с машины. От кого: вывод модели и содержимое документов (недоверенные данные), скомпрометированный или ошибающийся сервер в части вывода файлов, посторонние процессы и сеть, локальный пользователь с доступом к профилю.

| Риск (design.md, Risks) | Чем закрыт в клиенте | Где проверяется |
|---|---|---|
| Протокол не детализирован (конверт, курсор, коды, токен) | Схема из `@megabrain/contracts` 0.1.0, mock-шлюз проверяет каждое сообщение той же схемой | `test/int/gateway-connection.test.ts` |
| Вывод модели исполняет код в интерфейсе | Разметка разбирается в элементы React без HTML; ссылки только http(s) и только через main; CSP без `unsafe-inline`; renderer в песочнице без Node.js | `renderer/lib/markdown.test.tsx`, `test/e2e/shell.e2e.ts` |
| Подмена решения о согласовании текстом модели | Отдельное окно согласования под управлением main показывает фактические аргументы из `approval.request` и полный путь; решение принимается только из этого окна (IPC сверяет отправителя) и уходит один раз | `src/main/approvals.test.ts`, `test/e2e/flows.e2e.ts` |
| Чтение за пределами открытых папок (`..`, ссылки, абсолютные пути, особенности Windows) | Канонизация `realpath`, граница по компоненту пути, повторная проверка в исполнителе, открытие с `O_NOFOLLOW` и сверкой inode (гонка подмены ссылки); ответ не раскрывает существование пути | `src/shared/fs/resolve.test.ts` |
| Закрытый список неполон и различается по ОС | Список по категориям в коде с тестами для Linux, macOS и Windows; действует при любой политике; запрещённые объекты не появляются в выдаче; домашняя папка целиком — с предупреждением | `src/shared/fs/resolve.test.ts`, `src/executor/tools.test.ts` |
| Утечка файлов наружу после чтения (концепт 14, №12) | Основная защита на сервере. В клиенте: файл уходит только через `fs.upload` после согласия на устройстве (путь, размер, назначение), тип по политике до согласия и сигнатура после; журнал операций и выключатель доступа к файлам | `test/int/pipeline.test.ts` |
| Инструкции для модели внутри файлов | Клиент не фильтрует содержимое; гарантирует только, что текст не исполняется в интерфейсе и не меняет решения о согласовании | см. выше |
| Парсеры документов — поверхность атаки | Разбор PDF/DOCX/XLSX только в исполнителе (`utilityProcess`, пустое окружение, без токена и соединения со шлюзом), таймаут вызова и предел памяти кучи; сбой исполнителя не роняет main — процесс перезапускается | `src/executor/tools.test.ts`, `test/e2e/shell.e2e.ts` |
| Кража токена | Токен только в main; в хранилище ключей ОС через `safeStorage`, без него — только в памяти; в renderer, исполнитель, журналы и файлы профиля не попадает | `test/int/session.test.ts` («поиск токена в файлах профиля») |
| Входящие подключения к машине | Только исходящее wss-соединение; вход — через системный браузер и ссылку `megabrain://`, без локального сервера | `test/e2e/no-listen.e2e.ts` |
| Разрыв связи посреди `device.call` | Идемпотентность по `callId`, результат хранится 120 с; повтор `fs.upload` не загружает файл второй раз и не открывает второе окно | `test/int/pipeline.test.ts` |
| Отзыв сессии или устройства | Без повторных подключений; токен удаляется; идущие локальные вызовы прерываются, новые не исполняются | `test/int/core.test.ts`, `test/e2e/flows.e2e.ts` |
| Клиент — единственный исполнитель политики устройства | Политику применяет main; модифицированный клиент может её обойти, поэтому сервер не полагается на неё: отзыв устройства и права на инструменты проверяет core | вне клиента |
| Неподписанные сборки | Только внутренний пилот; подписание и автообновление — этап 3 | — |
| Недоверенный HTML-артефакт в предпросмотре (сеть, хранилище, IPC, диалоги, зависания) | Изолированный `WebContentsView` с новой in-memory сессией `session.fromPartition` и схемой `agent-page://<previewId>`, без `<iframe>` и без ослабления CSP `app://ui`; 100% блок сети (`webRequest` + ответная CSP), запрет разрешений/`window.open`/навигации/скачиваний, подавление `beforeunload` и JS-диалогов через CDP, сторож `__sandboxTick` + `render-process-gone`, минимальный preload без `contextBridge`, проверка SHA-256 и лимита 10 МБ | `src/main/page-preview.test.ts`, `src/shared/ipc.test.ts`, `test/e2e/page-preview.e2e.ts` |
| Вредоносные сниппеты поиска, перехват хоткея из HTML-предпросмотра и утечка выдачи на диск | Строгая валидация `search.query` и `search.context` (`.strict()`), отмена запросов при обрыве/выходе и нулевое кэширование запросов, сниппетов и исторического контекста на диске; подсветка совпадений только React-элементами `<mark>` по диапазонам сервера без `dangerouslySetInnerHTML` и без ослабления CSP; перехват `Cmd/Ctrl+K` внутри HTML-предпросмотра исключительно в main (`before-input-event`) без прав в `page-preview-preload.ts`; файлы открываются строго в правой 60% сплит-панели | `src/shared/search.test.ts`, `src/shared/ipc.test.ts`, `src/main/search.test.ts`, `src/main/page-preview.test.ts`, `test/int/search.int.test.ts`, `renderer/components/workspace-search.test.tsx`, `test/e2e/workspace-search.e2e.ts` |
| Вредоносные `.docx` (ZIP-бомбы, XXE, `javascript:`-ссылки, SVG, ослабление CSP редактором) | Скачивание, разбор и компиляция `.docx` исключительно в main с лимитом 10 МБ, защитой от ZIP-бомб (≤ 500 записей, ≤ 40 МБ распакованных данных, коэффициент ≤ 100:1, запрет `..`), `processEntities: false`, белым списком ссылок (`http:`/`https:`/`mailto:`) и magic-byte проверкой растровых PNG/JPEG/WebP; renderer получает только провалидированный JSON `DocBlueprint` v1 через 3 `.strict()` IPC-канала и рендерит TipTap Core (`injectCSS: false`, только статические CSS-классы) в правой 60% сплит-панели при неизменной `style-src 'self'` | `src/shared/docx-kit/docx-kit.test.ts`, `src/shared/ipc.test.ts`, `src/main/space-files.test.ts`, `test/int/docx.int.test.ts`, `renderer/components/docx-editor.test.tsx`, `test/e2e/docx-editor.e2e.ts` |

Остаточные риски этапа 1: исполнитель делает единственный сетевой запрос — `PUT` по временной ссылке загрузки из `fs.upload` (после согласия пользователя), поэтому полностью без сети он не работает; журнал операций хранится в профиле открытым текстом (пути и итоги, без содержимого); полная модель угроз — до этапа 2.
