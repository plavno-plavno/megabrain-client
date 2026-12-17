# Proposal

## Why

После этапов 1–3 клиент умеет открывать в правой 60% сплит-панели Markdown/код, DOCX, постраничные PDF и растровые изображения с `bbox`, а также работать с именованными контекстами и `<ContextBar>`. На этапе 4 (`space-context-stage-4`) агенты начинают отвечать со ссылками на листы и строки таблиц Excel/CSV (`anchor.kind === "table"`) и таблицы подключённых БД (`anchor.kind === "db"`). Сейчас `.xlsx` открываются только как плоский текст `<pre>`, а `.csv`/`.tsv` — в текстовом редакторе без вкладок листов и навигации к строке. Нужно добавить встроенный табличный просмотрщик `TablePreviewPane` строго в правой 60% сплит-панели (`w-[60%]`, без модалок) и поддержку цитат таблиц и БД (концепт контекстов §§8, 11, 12; `AGENTS.md`).

## What Changes

- Новый строго валидируемый IPC-канал `space.readTable` (`MAIN_INVOKE` → `readSpaceTable` в `preload.ts`, `api.ts` и `docs/architecture.md`) с поддержкой опциональных `sourceScope?`, `versionId?`, `threadId?`, `conversationId?`:
  - для локальных/Space-файлов `.xlsx`/`.csv`/`.tsv` main-процесс (или шлюз `context.table`) разбирает листы и строки без передачи сырых байт ZIP/XML в renderer и без кэширования на диск (лимит 10 МБ, до 500 строк на лист);
  - для расшаренных контекстов и снимков (`sourceScope`/`versionId`) используется WS-команда шлюза `context.table` → `context.table.result`.
- Новый компонент `TablePreviewPane` (`renderer/components/table-preview.tsx`) внутри `FilePreviewPane` (`w-[60%]`, строго без `role="dialog"` и `fixed inset-0`): переключение вкладок листов, табличная сетка с нумерацией строк, подсветка диапазона строк `rowStart..rowEnd` и колонки `col` по якорю цитаты, строка фильтрации, сводка «строк / колонок» и кнопки «Сохранить» / «Открыть в системе» под строгой CSP `style-src 'self'` (0 inline `style="..."`).
- Поддержка цитат `anchor.kind === "table"` (иконка таблицы, формат «Лист «Q4», стр. 14», переход прямо на лист и строку в `TablePreviewPane`) и `anchor.kind === "db"` (иконка БД, формат «БД · orders», безопасная подсказка/инфо-баннер без попытки скачать файл БД) в `CitationList`, `SpaceThreadView`, `SpaceFilesPage`, `SpaceContextsPage` и `Dialog`.
- Полная локализация новых строк на 9 языков + RTL (`pnpm i18n:keys --check`) и реальный Electron Playwright E2E-тест `test/e2e/space-context-stage4.e2e.ts`.
- **Отложено на следующие этапы:** бейдж `Verified` корпоративных регламентов и кураторские метаданные Департамента/Компании — **Этап 5**; аудиоплеер `AudioPreviewPane` — **Post-MVP**.

## Capabilities

### New Capabilities

### Modified Capabilities
- `space-context-ui`: встроенный табличный просмотрщик `TablePreviewPane` для `.xlsx`/`.csv`/`.tsv` в правой 60% сплит-панели с вкладками листов и подсветкой строк, IPC `space.readTable` (`context.table`), отображение и навигация цитат `table` и `db`, 9 языков + RTL и строгая CSP.

## Impact

- Затронутые файлы `megabrain-client`: `src/shared/{context,space-files,ipc}.ts`, `src/main/{space-files,space-actions,main}.ts`, `src/preload/preload.ts`, `renderer/lib/{api,markdown,utils}.ts`, `renderer/components/{table-preview,markdown-preview,space-files,space-thread,space-contexts,app}.tsx`, `docs/architecture.md`, `renderer/lib/i18n/*.json`, `test/e2e/space-context-stage4.e2e.ts`.
- Безопасность: разбор `.xlsx`/`.csv`/`.tsv` только в `main` или на сервере (`context.table`), нуль локального кэширования контента на диск, строгая CSP (`style-src 'self'`), нуль модалок для превью файлов (`AGENTS.md`).
