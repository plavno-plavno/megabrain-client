# Proposal

## Why

Платформенный системный агент `page-builder` (инструмент `page.create`) создаёт интерактивные автономные `.html`-страницы (презентации, дашборды, отчёты, диаграммы, матрицы сравнения) и сопроводительные отчёты проверки `.report.json`. Сейчас `megabrain-client` умеет открывать `.html` только как исходный текст в CodeMirror или во внешнем браузере, не показывает многошаговый прогресс генерации (`page.progress`) и работает на Electron `45.6.1` (тогда как песочница сборки и проверки в `megabrain-core` закреплена на `45.7.0`). Пользователям нужен живой изолированный предпросмотр сгенерированных страниц прямо в правой сплит-панели клиента без ослабления CSP, без всплывающих окон и с прозрачным отображением статуса и отчёта проверки (концепт 4.2, 4.4, 11.5).

## What Changes

- **Живой изолированный HTML-предпросмотр в `FilePreviewPane` (`src/main/`, `src/preload/`, `renderer/components/markdown-preview.tsx`):**
  - Отрисовка `.html`-артефактов (до 10 МБ) и произвольных `.html`/`.htm`-файлов пространства в изолированном `WebContentsView` главного процесса, позиционируемом точно по области содержимого существующей правой сплит-панели `FilePreviewPane` (`w-[60%]`, горизонтальный `flex`-сплит, левая часть чата/контента остаётся видимой и интерактивной, без всплывающих окон, `role="dialog"` и `fixed inset-0` модальных подложек).
  - Без `<iframe>` и без ослабления строгой CSP renderer'а (`src/main/csp.ts` сохраняет `default-src 'none'` и `frame-src 'none'`).
  - Изоляция каждого предпросмотра: собственная `standard`+`secure` схема `agent-page://<previewId>/index.html`, новая эфемерная in-memory сессия `session.fromPartition` на каждый предпросмотр, 100% блокировка внешней сети (`webRequest` + строгая ответная CSP), `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, отсутствие preload с сырым IPC, запрет разрешений, `window.open`, загрузок и навигации наружу, подавление `beforeunload` и JS-диалогов (`alert`/`confirm`/`prompt`), сторож зависаний и безопасный fallback при падении рендерера (`render-process-gone`).
  - Панель управления в шапке `FilePreviewPane`: переключение режимов «Просмотр» ↔ «Код» (CodeMirror) ↔ «Отчёт проверки» (встроенная панель внутри тех же 60%, не модалка), бейдж статуса проверки (`passed` / `passed_with_warnings` / `best_effort`), «Сохранить как…» через системный диалог, «Открыть в браузере» с явным подтверждением пользователя, корректная передача фокуса клавиатуры в слайды/контролы и закрытие по необработанному `Esc` или кнопке «Закрыть».
  - Произвольные (неартефактные) `.html`/`.htm`-файлы в «Файлах» и вложениях получают ту же zero-network изоляцию и переключатель «Просмотр» ↔ «Код» без бейджа проверки и без вкладки «Отчёт проверки».
- **Выравнивание версии Electron (`package.json`, `src/main/`, `FilePreviewPane`):**
  - Обновление и закрепление `electron` с `^45.6.1` до точной версии `45.7.0` для совпадения движка Blink/V8 с `megabrain-core/packages/page-sandbox`.
  - Неблокирующий баннер-предупреждение в шапке предпросмотра при несовпадении `artifact.page.electron` и фактической `process.versions.electron`.
- **Прогресс генерации и карточка HTML-артефакта (`src/shared/`, `src/main/gateway/connection.ts`, `renderer/components/`):**
  - Приём и маршрутизация потокового события `page.progress` (`runId`, `parentRunId`, `phase`, `iteration`, `maxIterations`, `message?`, `checks?`, `review?`, `thumbnail?`) для личного чата и тредов пространств.
  - Встроенная карточка прогресса в личном диалоге и тредах Space: 6-шаговый индикатор фаз («Анализ» → «План» → «Генерация» → «Поведение» → «Проверка» → «Визуал»), счётчик итераций, число ошибок/предупреждений проверок, оценка VLM, опциональная миниатюра (через main-процесс и `data:` без ослабления CSP), сворачивание рядом с итоговой `ArtifactCard`.
  - Расширение `tool.finished.artifact` опциональным объектом `page?: { sha256, status, electron, reportPath?, kind? }` и обновление `ArtifactCard` (иконка/метка `kind`, бейдж статуса проверки, открытие в правой 60% сплит-панели по клику).
- **Видимость платформенного инструмента `page.create`:** в текущей версии `megabrain-client` не отображает списки инструментов агентов (`SpaceRosterPage` показывает только привязанных агентов и MCP-подключения; управление инструментами агентов находится в `megabrain-cortex`). Ход вызова `page.create` отображается в ленте через карточку `page.progress` и `ArtifactCard`.
- **Документация и i18n:** синхронное обновление `docs/architecture.md`, `docs/concept/megabrain2-concept.md` (разделы 4.2, 4.4, 11.5) и словарей `renderer/lib/i18n/`.

### Что отложено на следующие этапы (Этап 2+)

- **Двусторонний интерактивный цикл `Submit`:** preload-мост `megabrain.submit(envelope)` с проверкой `userActivation`, подтверждением в хроме клиента с предпросмотром payload, валидацией по `submitSchema` и инъекцией `untrusted_artifact_result` в диалог, а также submit-back скилы (`testing-checklist`, `throwaway-editor`, `mind-map`, `brainstorm-grid`, `interactive-playground`, режим submit для `comparison-matrix`).
- **Потоковая догрузка промежуточных HTML-снапшотов:** живое обновление `WebContentsView` по мере прохождения промежуточных итераций до финализации артефакта.
- **Экспорт и презентационные режимы:** встроенная кнопка экспорта в PDF/PPTX, полноэкранное окно презентации (отложено до отдельного проектирования с учётом правила запрета попапов) и брендированные темы на уровне организации.

## Capabilities

### New Capabilities

- `html-page-preview`: изолированный встроенный предпросмотр `.html`-артефактов и HTML-файлов в правой 60% сплит-панели `FilePreviewPane` на базе `WebContentsView` с нулевой сетью, строгой изоляцией сессии и CSP, синхронизацией геометрии/z-порядка, режимами «Просмотр» / «Код» / «Отчёт проверки», устойчивостью к зависаниям и падениям, сохранением, подтверждённым открытием в браузере и контролем версии Electron `45.7.0`.
- `page-generation-progress`: приём и отображение живого 6-шагового прогресса генерации страниц (`page.progress`) в личном чате и тредах пространств, а также расширенная карточка HTML-артефакта (`ArtifactCard`) с типом страницы, статусом проверки и переходом к встроенному предпросмотру.

### Modified Capabilities

<!-- Спецификации в openspec/specs/ отсутствуют (`openspec list --specs` пуст); новые capabilities согласованы с незаархивированными изменениями stage-1-desktop-client, collaborative-spaces и thread-notifications-and-receipts. -->

## Impact

- **Зависимости и сборка:** `package.json` (`electron` закреплён на `45.7.0`), `pnpm-lock.yaml`, `scripts/build-app.mjs` (добавление изолированного бандла `dist/preload/page-preview-preload.cjs`).
- **Общие контракты и IPC:** `src/shared/page-agent.ts` (новый), `src/shared/space-files.ts`, `src/shared/dialog.ts`, `src/shared/ui.ts`, `src/shared/ipc.ts`, `src/preload/preload.ts`, `src/preload/page-preview-preload.ts` (новый).
- **Главный процесс:** `src/main/page-preview.ts` (новый), `src/main/main.ts`, `src/main/core.ts`, `src/main/gateway/connection.ts`, `src/main/space-actions.ts`; `src/main/csp.ts` остаётся без ослаблений.
- **Renderer UI:** `renderer/lib/api.ts`, `renderer/lib/utils.ts`, `renderer/components/markdown-preview.tsx`, `renderer/components/page-report-view.tsx` (новый), `renderer/components/page-progress-card.tsx` (новый), `renderer/components/space-files.tsx`, `renderer/components/app.tsx`, `renderer/components/space-thread.tsx`, `renderer/components/spaces-nav.tsx`, `renderer/components/space-members.tsx`, `renderer/lib/i18n/*`.
- **Межрепозиторный контракт (`megabrain-core`):** поток событий `page.progress`, расширение `tool.finished.artifact.page`, формат `.report.json`, совпадение версии Electron `45.7.0` с `packages/page-sandbox`.
- **Документация и тесты:** `docs/architecture.md` (проверяется `src/shared/architecture-doc.test.ts`), `docs/concept/megabrain2-concept.md`, модульные/компонентные/интеграционные тесты Vitest, e2e-тесты Playwright для Electron, проверка покрытия `scripts/scenario-coverage.mjs` и `scripts/i18n-keys.mjs --check`.
