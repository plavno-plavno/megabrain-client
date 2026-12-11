# Design

## Context

Мотивация и состав функциональности описаны в [proposal.md](proposal.md); наблюдаемые требования зафиксированы в спецификациях [html-page-preview](specs/html-page-preview/spec.md) и [page-generation-progress](specs/page-generation-progress/spec.md).

Текущее состояние `megabrain-client` и ограничения среды:

- **Electron и протоколы (`package.json`, `src/main/main.ts`, `src/main/csp.ts`):** клиент собран на `electron: "^45.6.1"`. В `src/main/main.ts` до `app.whenReady()` один раз вызывается `protocol.registerSchemesAsPrivileged` со схемой `app://ui`. Политика `src/main/csp.ts` строго запрещает фреймы и сторонние источники (`default-src 'none'`, `frame-src 'none'`, `img-src 'self' data:`, `style-src 'self'`, `script-src 'self' <sha256>`).
- **IPC и preload (`src/shared/ipc.ts`, `src/preload/preload.ts`, `src/shared/ipc.test.ts`, `src/shared/architecture-doc.test.ts`):** фиксированная таблица `MAIN_INVOKE` со строгими Zod-кортежами (`.strict()`), ограничением путей `spacePath` (`/^(inbox|docs|artifacts)\//` без `.` и `..`) и проверкой отправителя `fromApp(e.sender, e.senderFrame?.url) && e.sender.id === mainWindow?.webContents.id`. Автотесты `ipc.test.ts`, `shell.e2e.ts` и `architecture-doc.test.ts` проверяют соответствие каналов, отсутствие опасных паттернов в именах и синхронность таблицы `window.megabrain` в `docs/architecture.md`.
- **Файлы и предпросмотр (`src/main/space-actions.ts`, `renderer/components/markdown-preview.tsx`):** `FilePreviewPane` уже реализован как правая сплит-панель `w-[60%] min-w-[320px] shrink-0 flex-col` в личном диалоге (`renderer/components/app.tsx`), треде пространства (`renderer/components/space-thread.tsx`) и браузере файлов (`renderer/components/space-files.tsx`). Сейчас `.html`/`.htm` входят в `TEXT_PREVIEW_EXT` и открываются в CodeMirror с лимитом `MAX_PREVIEW = 2 МБ`, тогда как автономные HTML-артефакты `page-builder` достигают `10 МБ`.
- **DOM-оверлеи приложения:** в интерфейсе существуют полноэкранные модальные окна (`create-space-modal` в `spaces-nav.tsx`, `member-catalog-modal` в `space-members.tsx`) с `fixed inset-0 z-50 role="dialog" aria-modal="true"`, а также локальные поповеры левой колонки (`ctrl-agent-picker`, `mention-popover`, `readers-popover`). Нативный `WebContentsView` в Electron всегда рисуется поверх DOM главного окна, поэтому управление видимостью и z-порядком критично.
- **Шлюз и диалоги (`src/main/gateway/connection.ts`, `src/main/core.ts`, `src/shared/dialog.ts`, `src/shared/space-files.ts`):** потоки мультиплексируются по `streamKey` (`personal` и `space:<spaceId>:thread:<threadId>`). Расширения поверх `@megabrain/contracts` 0.1.0 извлекаются через `withExtensions`, а `thread.message` разбирается отдельной Zod-схемой до `ServerMessage.parse`.
- **Реестр агентов (`renderer/components/space-roster.tsx`):** клиент отображает список привязанных агентов (`agentId`, `title`, `currentVersion`, `status`) и MCP-подключений, но не рендерит списки инструментов агентов (редактирование инструментов и отображение платформенного `page.create` как несъёмного относится к `megabrain-cortex`).
- **Референс изоляции:** модель `AgentPreview` из `/mnt/sata/negabrain/features/smart-sandbox/src/agent-preview.ts` (Electron `45.7.0`, `WebContentsView`, in-memory partition, custom scheme, `webRequest` block, CDP watchdog).

## Goals / Non-Goals

**Goals:**
- Обеспечить изоляцию недоверенного HTML-кода в главном процессе (`WebContentsView`) при сохранении нулевого ослабления CSP renderer'а и правила 60% правой сплит-панели без всплывающих окон и модальных подложек.
- Гарантировать точное совмещение координат нативного `WebContentsView` (DIP + `zoomFactor`) и мгновенное скрытие при смене режимов, переключении контекста и появлении DOM-модалок.
- Поддержать сквозной цикл отображения генерации (`page.progress` → `ArtifactCard` → `FilePreviewPane` с режимами «Просмотр» / «Код» / «Отчёт проверки») одинаково для личного чата и тредов совместных пространств.
- Выровнять движок рендеринга клиента с `megabrain-core/packages/page-sandbox` на закреплённой версии Electron `45.7.0`.

**Non-Goals:**
- Двусторонний `megabrain.submit(envelope)` и submit-back скилы, потоковая догрузка промежуточных HTML-снапшотов, экспорт PDF/PPTX, полноэкранное окно презентации и брендированные темы организаций (отложены на этап 2+, см. [proposal.md](proposal.md)).
- UI списка инструментов агентов (не существует в `megabrain-client`).
- Генерация, сборка и VLM/axe-проверка страниц (ответственность `megabrain-core`).

## Decisions

### 1. Изолированный `WebContentsView` в главном процессе вместо `<iframe>` (`src/main/page-preview.ts`, `src/main/main.ts`)

Вводится модуль `src/main/page-preview.ts` с классом `PagePreviewManager` (один активный экземпляр на `mainWindow`, синглтон-слот: открытие нового предпросмотра предварительно освобождает предыдущий).

- **Регистрация кастомной схемы:** `PAGE_PREVIEW_SCHEME = "agent-page"` регистрируется в **едином** вызове `protocol.registerSchemesAsPrivileged` в `src/main/main.ts` до `app.whenReady()` вместе с `APP_SCHEME` (`app`):
  `{ scheme: "agent-page", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }`.
  *(Важное ограничение Electron: повторный вызов `registerSchemesAsPrivileged` перезаписывает предыдущую регистрацию или приводит к ошибке.)*
- **Отдача из памяти и проверка целостности:** при вызове `pagePreview.open({ path, spaceId?, expectedSha256?, reportPath? })`:
  1. Проверяется расширение `.html` / `.htm` (иначе код `unsupported`).
  2. Через `SpaceActions.downloadBytes(path, spaceId, MAX_HTML_PREVIEW)` скачивается буфер размером до `10 * 1024 * 1024` байт (10 МБ, иначе `too_large`).
  3. Вычисляется `sha256` (`node:crypto`). Если передан `expectedSha256` (`artifact.page.sha256`) и хэш не совпал, предпросмотр отклоняется с кодом `integrity_mismatch` до создания `WebContentsView`.
  4. Создаётся уникальный `previewId` (`p-<randomHex16>`, `[a-z0-9-]`), неперсистентная сессия `session.fromPartition(\`page-preview-${previewId}\`, { cache: false })` и origin `agent-page://${previewId}`.
  5. `ses.protocol.handle("agent-page", ...)` отдаёт байты только для `url.host === previewId` и `pathname === "/" || pathname === "/index.html"` (иначе `403` / `404`), с заголовками:
     - `content-type: text/html; charset=utf-8`
     - `x-content-type-options: nosniff`
     - `cache-control: no-store`
     - `content-security-policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
- **Двойная блокировка сети и разрешений:**
  - `ses.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*", "ftp://*/*", "file://*/*"] }, ...)` безусловно вызывает `cb({ cancel: true })` (allowlist пуст на этапе 1) и увеличивает счётчик `blockedRequests`.
  - `ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))`, `ses.setPermissionCheckHandler(() => false)`, `ses.on("will-download", (e) => e.preventDefault())`.
  - На `view.webContents`: `setWindowOpenHandler(() => ({ action: "deny" }))`, `will-navigate` и `will-redirect` отменяются для любых URL вне `agent-page://${previewId}/`, `will-prevent-unload` отменяется (`e.preventDefault()`).
  - `webPreferences`: `session: ses`, `preload: join(root, "dist", "preload", "page-preview-preload.cjs")`, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `nodeIntegrationInWorker: false`, `nodeIntegrationInSubFrames: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, `navigateOnDragDrop: false`, `spellcheck: false`.
- **Подавление JS-диалогов и сторож зависаний (адаптация `agent-preview.ts`):**
  - Перед `loadURL` выполняется `await wc.loadURL("about:blank")` и подключается `wc.debugger.attach("1.3")` в главном процессе (`Runtime.enable`, `Page.enable`).
  - `Page.javascriptDialogOpening` немедленно закрывает `alert`/`confirm`/`prompt` через `Page.handleJavaScriptDialog({ accept: false })` — нативные блокирующие окна ОС не появляются никогда.
  - `Page.addScriptToEvaluateOnNewDocument` внедряет только невинную пробу живости event loop (`__sandboxTick` на `setInterval(..., 50)`), без экспорта функций и без IPC.
  - Фоновый heartbeat (интервал `500 ms`, таймаут `hangTimeoutMs = 5000 ms`) и гонка `loadURL` с таймаутом `15_000 ms` и `render-process-gone` выявляют синхронный бесконечный цикл (`while(true){}`), помечают состояние `"hung"`, вызывают `wc.forcefullyCrashRenderer()` и уведомляют renderer событием `{ kind: "pagePreview.state", previewId, state: "hung" | "crashed", reason }`.
  - При `reloadPagePreview` или ошибке падения старая сессия полностью утилизируется и создаётся новая свежая сессия поверх тех же верифицированных байт из памяти (без повторной загрузки по сети).

**Альтернативы:**
- `<iframe sandbox="allow-scripts">` в DOM renderer'а — **отвергнуто**: требует ослабить `frame-src 'none'` в `src/main/csp.ts`, делит жизненный цикл и сетевую политику с основным renderer'ом, не позволяет реализовать `webRequest` zero-network на отдельной сессии и не изолирует зависания event loop.
- `<webview>` — **отвергнуто**: отключён (`webviewTag: false`) и устарел в пользу `WebContentsView`.

### 2. Синхронизация границ (DIP + Zoom), Z-порядок и фокус клавиатуры

- **Координаты и масштаб:** `FilePreviewPane` в режиме `"preview"` рендерит контейнер `<div ref={viewportRef} data-testid="html-preview-host" className="relative min-h-0 flex-1 bg-background" />` под шапкой и баннерами. `ResizeObserver` (на `viewportRef` и `document.documentElement`), `window.resize` и изменения состава баннеров в шапке с коалесценцией через `requestAnimationFrame` передают `getBoundingClientRect()` (`x, y, width, height` в CSS-пикселях) в `pagePreview.setBounds`.
  В главном процессе `PagePreviewManager` переводит CSS-пиксели в целые DIP через `const z = mainWindow.webContents.getZoomFactor()` (не умножая на `devicePixelRatio`, так как `WebContentsView.setBounds` уже работает в DIP!) и зажимает прямоугольник внутри `mainWindow.getContentBounds()`. При `width < 10 || height < 10` представление скрывается. Дополнительно подписка на `mainWindow.webContents.on("zoom-changed")` и `mainWindow.on("resize")` инициирует перерасчёт.
- **Z-порядок поверх DOM:** так как `mainWindow.contentView.addChildView(view)` рисует нативный слой поверх DOM:
  1. `view.setVisible(false)` вызывается синхронно в main при переключении режима `FilePreviewPane` на `"source"` («Код») или `"report"` («Отчёт проверки»), а также в состояниях `"loading"`, `"error"`, `"crashed"`, `"hung"`.
  2. Вводится лёгкий механизм детекции перекрывающих модальных оверлеев в renderer: контекст `PagePreviewOcclusionContext` (используется `SpacesNav` для `create-space-modal` и `SpaceMembersPage` для `member-catalog-modal`) **плюс** страховочный `MutationObserver` на `document.body`, отслеживающий наличие `[role="dialog"][aria-modal="true"], [data-page-preview-occlude="true"]`. При наличии любого модального оверлея `FilePreviewPane` немедленно вызывает `setPagePreviewVisible({ previewId, visible: false })` и возвращает `visible: true` после закрытия оверлея.
  3. Поповеры левой колонки (`ctrl-agent-picker`, `mention-popover`, `readers-popover`) и drag-and-drop оверлеи геометрически ограничены левой `flex-1` колонкой (`overflow-x-hidden`), не заходя на правые 60%. Отдельное окно согласования (`approvalWindow`) является дочерним `BrowserWindow` и корректно отображается поверх главного окна.
- **Фокус клавиатуры и необработанный `Esc`:**
  - Клик по области `WebContentsView` переводит нативный фокус на страницу: клавиши презентаций (`ArrowRight`, `ArrowLeft`, `Space`, `f`, `n`) и доступные контролы (`Tab`, `Enter`, стрелки) доставляются странице напрямую. При фокусе контейнера с клавиатуры renderer вызывает `focusPagePreview(previewId)`.
  - Изолированный preload `src/preload/page-preview-preload.ts` (собирается в `dist/preload/page-preview-preload.cjs` через `scripts/build-app.mjs`) **не вызывает `contextBridge`** и **не открывает странице ни одного метода IPC или глобального объекта**. В изолированном мире preload он регистрирует единственный bubble-phase обработчик `window.addEventListener("keydown", ...)` и отправляет сигнал `pagePreview.unconsumedEscape` без аргументов **только** при `e.isTrusted === true && e.key === "Escape" && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey`.
  - Главный процесс проверяет `e.sender.id === active.webContents.id` и отправляет в `mainWindow` событие `{ kind: "pagePreview.escape", previewId }`, по которому `FilePreviewPane` вызывает `onClose()`. Синтетические события страницы (`isTrusted === false`) игнорируются; если страница сама перехватила `Esc` (`e.preventDefault()`), предпросмотр остаётся открытым, а кнопка «Закрыть» в шапке всегда доступна.
- **Уборка ресурсов:** размонтирование `FilePreviewPane` (закрытие, смена треда, вкладки, экрана или диалога) вызывает `closePagePreview(previewId)`. Дополнительно main принудительно уничтожает активный предпросмотр при `session.logout`, `space.revoked` (если `active.spaceId === revokedSpaceId`), `mainWindow.on("closed")` и завершении приложения: `removeChildView`, остановка сторожа, `debugger.detach()`, `wc.close()`, `ses.protocol.unhandle("agent-page")`, `await ses.clearStorageData()`, обнуление буфера байт.

### 3. Поверхность IPC, политика произвольных `.html` и открытие в браузере

Новые каналы `MAIN_INVOKE` (`src/shared/ipc.ts`) и методы `window.megabrain` (`src/preload/preload.ts`) — все проверены на соответствие ограничениям `ipc.test.ts` (только буквы и точки, без запрещённых подстрок), `shell.e2e.ts` и `architecture-doc.test.ts`:

| Метод `window.megabrain` | Канал `MAIN_INVOKE` | Аргументы (`.strict()`) | Назначение |
|---|---|---|---|
| `openPagePreview` | `pagePreview.open` | `{ path: spacePath, spaceId?, expectedSha256?, reportPath? }` | Скачать HTML (≤ 10 МБ), сверить SHA-256, поднять `WebContentsView`, вернуть `{ previewId, electronVersion, sha256, bytes }` |
| `setPagePreviewBounds` | `pagePreview.setBounds` | `{ previewId, bounds: { x, y, width, height } }` | Обновить DIP-границы `WebContentsView` |
| `setPagePreviewVisible` | `pagePreview.setVisible` | `{ previewId, visible: boolean }` | Показать/скрыть нативный слой (переключение режимов, модальные оверлеи) |
| `reloadPagePreview` | `pagePreview.reload` | `{ previewId }` | Пересоздать изолированную сессию из кэшированных байт после зависания/падения |
| `focusPagePreview` | `pagePreview.focus` | `{ previewId }` | Передать клавиатурный фокус внутрь `WebContentsView` |
| `closePagePreview` | `pagePreview.close` | `{ previewId }` | Закрыть и освободить активный предпросмотр |
| `readPageSource` | `pagePreview.readSource` | `{ path: spacePath, spaceId? }` | Получить UTF-8 исходник `.html` (≤ 10 МБ; переиспользует буфер активного предпросмотра), `{ text, bytes, editable }` |
| `readPageReport` | `pagePreview.readReport` | `{ path: spacePath, spaceId? }` | Скачать (≤ 2 МБ) и провалидировать `.report.json` |
| `openPageInBrowser` | `pagePreview.openInBrowser` | `{ path: spacePath, spaceId?, confirmed: z.literal(true) }` | После явного подтверждения записать временную `.html`-копию и открыть в системном браузере |
| `readPageThumbnail` | `pagePreview.readThumbnail` | `{ path: spacePath, spaceId? }` | Скачать миниатюру (≤ 512 КБ), проверить растровую сигнатуру PNG/JPEG/WebP и вернуть `data:` URI |

- **Единая политика для всех `.html`/`.htm` файлов:**
  - Агентские HTML-артефакты (открыты из `ArtifactCard` с `artifact.page` либо из `SpaceFilesPage`, где в том же каталоге найден парный `<name>.report.json`) открываются в режиме «Просмотр» по умолчанию, показывают бейдж статуса, предупреждение о несовпадении версии Electron (если есть), вкладку «Отчёт проверки», а режим «Код» работает только на чтение (сохраняя верифицированный `sha256`).
  - Произвольные `.html`/`.htm` файлы (в `inbox/`, `docs/` или `artifacts/` без `page` и без `.report.json`) открываются в той же правой 60% сплит-панели с тем же zero-network `WebContentsView` и переключателем «Просмотр» ↔ «Код», но без бейджа проверки и без «Отчёта проверки». При `canEdit && bytes <= 2 МБ` их можно редактировать в «Код» и сохранять в пространство (`writeSpaceText`) с автоматическим перезапуском предпросмотра при возврате в «Просмотр».
  - Для крупных минифицированных HTML (> 2 МБ или строки > 10 000 символов) `CodeEditor` отключает `lineWrapping` и тяжёлое сворачивание в read-only режиме, чтобы не тормозить рендерер.
- **«Сохранить как…» и «Открыть в браузере»:**
  - «Сохранить как…» использует существующий `space.save` (`dialog.showSaveDialog` в main).
  - Нажатие «Открыть в браузере» раскрывает **встроенную** полосу подтверждения в шапке `FilePreviewPane` (без модалок; `ResizeObserver` автоматически сдвигает `WebContentsView` ниже): «Страница откроется в системном браузере вне изолированной песочницы без блокировки сети. Продолжить? [Открыть] [Отмена]». Только после нажатия «Открыть» вызывается `pagePreview.openInBrowser({ ..., confirmed: true })`, который проверяет `.html`/`.htm` и `confirmed === true`, сохраняет временную копию в `tempDir/megabrain-pages/<uuid>/<safeName>.html` и вызывает `shell.openPath`.

### 4. Протокол `page.progress`, метаданные `artifact.page` и `.report.json` (`src/shared/page-agent.ts`)

- **Новые схемы в `src/shared/page-agent.ts`:**
  - `ArtifactPageMeta`: `{ sha256: /^[a-f0-9]{64}$/i, status: "passed" | "passed_with_warnings" | "best_effort", electron: string, reportPath?: spacePath, kind?: string }`.
  - `PageProgressEvent`: `{ type: "page.progress", cursor?: string, runId: string, parentRunId: string, phase: "analyze" | "plan" | "generate" | "behavior" | "check" | "visual" | "snapshot" | "done" | "failed", iteration: int >= 0, maxIterations: int >= 1, message?: string, checks?: { errors: int >= 0, warnings: int >= 0 }, review?: { overall: number /* 0..5 */, pass: boolean }, thumbnail?: string | { path: string }, streamKey?, spaceId?, threadId?, author? }`.
  - `PageVerificationReport`: защитная Zod-схема (`.passthrough()` не прокидывается в DOM — неизвестные поля отбрасываются) для секций `status`, `kind`, `iterations`, `maxIterations`, `manifest`, `build`, `checks` (принимая оба ключа `viewports` и `results`), `behave`, `visual`. Все строки рендерятся только как обычный текст React (`PageReportView`).
- **Интеграция в шлюз и `DialogState`:**
  - `GatewayConnection` (`src/main/gateway/connection.ts`) распознаёт `raw.type === "page.progress"` до `ServerMessage.parse` (аналогично `thread.message`), маршрутизирует по `resolveStreamKey`, дедуплицирует и сохраняет `cursor`, если он присутствует.
  - `withExtensions` (`src/shared/space-files.ts`) для `tool.finished` разбирает `artifact` с опциональным `page`: если `artifact.page` невалиден, отбрасывается только `page`, а сама карточка `Artifact` сохраняется.
  - `DialogItem` (`src/shared/dialog.ts`) дополняется вариантом `kind: "page_progress"` (ключ `id = runId`), накапливающим 6-шаговый прогресс (`analyze` → `plan` → `generate` → `behavior` → `check` → `visual`). При увеличении `iteration` фазы с `generate` по `visual` переводятся в новый цикл, а `analyze`/`plan` остаются завершёнными. При `phase: "done"` и появлении связанного `tool.finished` с `artifact.page` карточка `PageProgressCard` сворачивается в компактную раскрываемую сводку рядом с `ArtifactCard`; при `phase: "failed"` остаётся развёрнутой с текстом ошибки.
- **Миниатюры без ослабления CSP:** `PageProgressCard` принимает только `data:image/(png|jpeg|webp);base64,...` (≤ 512 КБ, никогда `image/svg+xml` и никогда `http(s):`). Если `thumbnail` пришёл как путь пространства, компонент запрашивает `readPageThumbnail({ path, spaceId })`, а main проверяет магические байты PNG/JPEG/WebP и возвращает `data:` URI.
- **Обновление `ArtifactCard` (`renderer/components/space-files.tsx`):** принимает опциональный `page?: ArtifactPageMeta`; при его наличии показывает иконку/метку `kind` (презентация, дашборд, диаграмма, отчёт, сравнение, таймлайн и fallback «Страница»), цветной бейдж статуса проверки и по клику на карточку или кнопку «Открыть» передаёт в `FilePreviewPane` объект `{ path, spaceId, page }` вместо одной строки `path`.

### 5. Выравнивание Electron `45.7.0`, i18n и документация

- В `package.json` версия `"electron"` обновляется и жёстко закрепляется на `"45.7.0"` (без `^`), синхронно с `megabrain-core/packages/page-sandbox`.
- `FilePreviewPane` сравнивает `artifact.page.electron` с `electronVersion` из ответа `pagePreview.open`; при расхождении выводит неблокирующий amber-баннер в шапке предпросмотра.
- Все новые русские строки в `renderer/` и `src/main/` оборачиваются в `t()` / `tr()`, переводы добавляются во все 8 словарей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) и `keys.json` (проверяется `pnpm i18n:keys --check`).
- Синхронно обновляются `docs/architecture.md` (таблица `window.megabrain`, таблица процессов и модель угроз для изолированного HTML-предпросмотра, проверяется `architecture-doc.test.ts`) и `docs/concept/megabrain2-concept.md` (разделы 4.2, 4.4, 11.5).

## Risks / Trade-offs

- **Нативный `WebContentsView` рисуется поверх DOM при открытии новых выпадающих меню или модалок** → Снижается комбинацией `PagePreviewOcclusionContext` + `MutationObserver` на `[role="dialog"][aria-modal="true"]` и `[data-page-preview-occlude="true"]`, плюс принудительным скрытием в режимах «Код»/«Отчёт»/ошибки.
- **Крупные однофайловые HTML-артефакты (до 10 МБ с встроенными woff2/SVG/JS) могут замедлять CodeMirror 6 в режиме «Код»** → Верифицированные артефакты и файлы > 2 МБ открываются в «Код» только на чтение; для больших файлов/длинных минифицированных строк отключается `lineWrapping`, а буфер переиспользуется из памяти main без повторного скачивания.
- **Отключение песочницы ОС на Linux в dev/e2e (`ELECTRON_DISABLE_SANDBOX=1`)** → Изоляция на уровне Electron (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, in-memory partition, `webRequest` block, ответная CSP и сторож зависаний) действует всегда; полная проверка с setuid `chrome-sandbox` выполняется с `MB_KEEP_OS_SANDBOX=1`.
- **Изменение формата `.report.json` в `megabrain-core` на ранней стадии** → Защитная Zod-схема с опциональными секциями, поддержкой `checks.viewports` и `checks.results` и аккуратным отображением отсутствующих блоков.
- **Нагрузка от CDP-сторожа (`500 ms`) в интерактивном просмотре** → В один момент времени существует не более одного активного `WebContentsView`, проба читает одно целочисленное свойство и останавливается при скрытии или закрытии предпросмотра; при падении рендерера дополнительно страхует нативное событие `render-process-gone`.

## Migration Plan

1. Обновить `"electron"` на `"45.7.0"` в `package.json`, обновить `pnpm-lock.yaml` и проверить сборку `pnpm build` и прогон всех существующих тестов (`pnpm check && pnpm test:int && pnpm e2e`).
2. Развернуть изменения по слоям (схемы и IPC → `PagePreviewManager` и preload → поток `page.progress` и `DialogState` → компоненты `FilePreviewPane` / `PageReportView` / `PageProgressCard` / `ArtifactCard` → i18n и документация).
3. Полная обратная совместимость: при подключении к шлюзу без `page.progress` и `artifact.page` все существующие сценарии личного чата, пространств, файлов и текстового предпросмотра продолжают работать без изменений. При необходимости отката достаточно отключить ветку `isHtmlPath` в `FilePreviewPane` (возврат к CodeMirror-просмотру).

## Open Questions

- **Согласованные контракты с `megabrain-core` (подтверждены при кросс-ревью change `generic-page-agent`):**
  - `page.progress` является долговечным `StreamEvent` с монотонным `cursor` в Redis Streams (догон по `stream.resume` и дедупликация по курсору);
  - `page.progress.thumbnail` передаётся либо как Space-путь внутри `artifacts/` (скачивается main через `files.download` → проверка сигнатуры PNG/JPEG/WebP, ≤ 512 КБ → `data:` URI), либо как растровый `data:image/(png|jpeg|webp);base64,...` URI (≤ 512 КБ; SVG и `http(s)://` запрещены);
  - `review.overall` имеет шкалу `0..5` (прохождение при `overall >= 4` и минимуме по 8 критериям `>= 3`);
  - `.report.json` сохраняется рядом с `<slug>.html` (`<slug>.report.json`) с верхнеуровневыми секциями `manifest`, `build`, `checks`, `behave`, `visual`; клиент защитно принимает `checks.viewports` и `checks.results`.
- **Прямой запуск `page-builder` из каталога клиента на этапе 1 (вопрос к продукту / `megabrain-cortex`):** на этапе 1 основной вход — делегирование через `page.create@1` из любого клиентского агента; нужно подтвердить, требуется ли на этапе 1 прямой чат с `page-builder` из каталога агентов клиента или достаточно делегирования.
