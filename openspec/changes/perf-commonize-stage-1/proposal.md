# Proposal

## Why

Аудит производительности и дублирования кода выявил в `megabrain-client` критичные узкие места на горячем пути ввода-вывода, памяти и холостой нагрузки CPU/GPU, а также активный дрейф локальных Zod-схем относительно `@megabrain/contracts` (аудит 1.1, 1.3, 1.4, 2.1). Сейчас каждый стриминговый токен LLM вызывает полную синхронную перезапись файла курсоров на диске (`mkdir` + `writeFile` + `rename` в `src/main/gateway/cursor-store.ts`), предпросмотр текста и загрузка вложений буферизуют до 200 МБ в RAM до проверки лимита размера, в простое непрерывно работают цикл `requestAnimationFrame` (`renderer/lib/smooth-scroll.ts`) и зацикленные декодеры 1.2 МБ MP4 `<video>` в сайдбаре, а локальное ограничение `departmentName: min(1)` и расхождения в `QuotaExceededDetail` / `NamedContextSummary` способны отклонять валидные ответы сервера. Этап 1 устраняет эти высокоприоритетные дефекты минимально инвазивными правками без изменения протоколов IPC и при сохранении всех инвариантов безопасности, CSP, 60%-превью (`AGENTS.md`) и 9-язычной i18n/RTL.

## What Changes

- **Дебаунс и атомарная запись курсоров Gateway (`src/main/gateway/cursor-store.ts`, `src/main/gateway/connection.ts`, `src/main/core.ts`, `src/main/main.ts`):**
  - Перевести `fileMultiCursorStore` на коалесценцию записей с таймером дебаунса `500–1000 мс` вместо записи на диск на каждый стриминговый токен (`assistant.delta`).
  - Выполнять атомарную запись через уникальное временное имя (`${file}.${pid}.${seq}.tmp` с `mode: 0o600`), исключая гонки между параллельными записями.
  - Добавить метод принудительного сброса `flush()` и вызывать немедленный сброс на `stream.snapshot`, финальных событиях хода (`assistant.message`, `run.finished`, `run.failed`, `quota.exceeded`), при отключении/выходе из сессии и на `before-quit` в Electron Main.
- **Потоковое ограничение размера превью и ранняя проверка вложений (`src/main/space-actions.ts`, `src/preload/preload.ts`):**
  - Передавать лимит `MAX_PREVIEW` (`2 МБ`) в `download(path, spaceId, MAX_PREVIEW)` внутри `readMarkdown` и `readText` и реализовать потоковое чтение тела `Response.body` с немедленной отменой (`AbortController` / `reader.cancel()`) при превышении `maxBytes`, полностью устраняя буферизацию до `200 МБ` в памяти даже при отсутствии или недостоверности заголовка `Content-Length`.
  - В `attachDroppedFiles` (`src/preload/preload.ts`) проверять `f.size <= 50 * 1024 * 1024` **до** вызова `f.arrayBuffer()`, предотвращая OOM-всплески при перетаскивании/вставке крупных файлов без локального пути.
- **Устранение холостой нагрузки CPU/GPU (`renderer/lib/smooth-scroll.ts`, `renderer/components/ui/spring-logo.tsx`, `renderer/components/app.tsx`):**
  - Перевести цикл `useSmoothScroll` (Lenis) в режим «по требованию»: запускать `requestAnimationFrame` только при активном пользовательском/программном скролле и автоматически останавливать цикл при падении скорости (`Math.abs(velocity) < 0.01`) и достижении целевой позиции, с сохранением фолбэка `prefers-reduced-motion: reduce`.
  - Снизить постоянную GPU/декодерную нагрузку от зацикленного 1.2 МБ MP4 (`/media/login-wave.mp4`): в компактном сайдбаре заменить постоянно крутящийся `<video>` на лёгкую статическую графику/CSS-градиент без inline `style="..."` (либо приостанавливать при скрытии вкладки/окна через `visibilitychange` и `IntersectionObserver` с уважением `prefers-reduced-motion`).
- **Выравнивание локальных Zod-схем с `@megabrain/contracts` (`src/shared/context.ts`, `src/shared/quotas.ts`):**
  - Убрать `.min(1)` с поля `departmentName` в `CitationRef`, `NamedContextSummary` и `ActiveContextChip` (`z.string().max(200).optional()`), чтобы пустая строка `""` от сервера не приводила к молчаливому отбрасыванию цитат и списков контекстов.
  - Выровнять `QuotaExceededDetail.remaining` (`z.literal(0)`) и опциональную обработку `NamedContextSummary.expired` (вычисление фактического статуса просрочки по `expiresAt` при отсутствии поля `expired` в ответе) в точном соответствии с `@megabrain/contracts`.

## Что отложено на следующие этапы

- **Этап 2 (`perf-commonize-stage-2`):** ленивая загрузка `CodeEditor` и 9 грамматик Lezer (~791 КБ стартового JS), коалесценция IPC-дельт и переход ленты на `useSyncExternalStore` + `React.memo` для `Markdown`, дебаунс `DocxEditorPane`, устранение 8-кратного перепарсинга в `SpaceFiles.extract`, вынос парсинга DOCX/XLSX в `ExecutorHost` с прямым `Uint8Array` и LRU-кэш скачиваний, виртуализация `TablePreviewPane` и длинных чатов, TTL-кэш списков контекстов.
- **Этап 3 (`perf-commonize-stage-3`):** обновление `@megabrain/contracts` до `0.2.0` и подключение `@megabrain/docx-kit` `0.2.0` с удалением зеркалируемых файлов `src/shared/` и `src/shared/docx-kit/`, единая оболочка `PreviewPaneShell`, общие модули чата `renderer/components/chat/`, унификация `GatewayRpcChannel`, `src/shared/paths.ts`, `renderer/lib/format.ts`, `renderer/lib/ipc-errors.ts` и `renderer/test-utils/mock-megabrain.ts`.
- **Серверные и административные оптимизации:** правки пула БД, индексов, `StreamHub`, Temporal и Cortex Admin выполняются отдельными изменениями в репозиториях `megabrain-core` и `megabrain-cortex`.

## Capabilities

### New Capabilities

- `client-runtime-efficiency`: эффективность выполнения и ресурсная дисциплина `megabrain-client` — дебаунс и атомарная запись курсоров Gateway с немедленным сбросом на контрольных точках, потоковое ограничение памяти при предпросмотре и проверке размера вложений до чтения буфера, остановка холостого `requestAnimationFrame` и устранение фоновой видео-нагрузки в простое при сохранении строгой CSP, безопасности и 9-язычного RTL-интерфейса.

### Modified Capabilities

- `space-context-ui`: выравнивание клиентских Zod-схем контекста и квот (`departmentName`, `QuotaExceededDetail.remaining`, `NamedContextSummary.expired`) с `@megabrain/contracts` для предотвращения отбрасывания валидных цитат, чипов и событий квот.

## Impact

- **Главный процесс и preload:** `src/main/gateway/cursor-store.ts`, `src/main/gateway/connection.ts`, `src/main/core.ts`, `src/main/main.ts`, `src/main/space-actions.ts`, `src/preload/preload.ts`. Новые каналы в `MAIN_INVOKE` не добавляются; `src/main/csp.ts`, `src/preload/page-preview-preload.ts` и граница безопасности токена не изменяются.
- **Общие схемы:** `src/shared/context.ts`, `src/shared/quotas.ts`.
- **Renderer UI:** `renderer/lib/smooth-scroll.ts`, `renderer/components/ui/spring-logo.tsx`, `renderer/components/app.tsx`. Все встроенные превью файлов сохраняют раскладку `w-[60%]` (`AGENTS.md`), 0 модальных окон, 0 inline `style="..."` и полную RTL-совместимость.
- **Тесты и проверки:** `src/main/gateway/cursor-store.test.ts`, `src/main/space-files.test.ts`, новые/расширенные тесты `preload`, `smooth-scroll`, `spring-logo`, `context`/`quotas` и Electron Playwright E2E, а также `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm i18n:keys --check`, `pnpm build` и `MB_CHANGE=perf-commonize-stage-1 pnpm coverage:scenarios`.
