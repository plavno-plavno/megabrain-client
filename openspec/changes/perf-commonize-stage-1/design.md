# Design

## Context

Мотивация и границы этапа зафиксированы в [proposal.md](proposal.md); наблюдаемые требования — в спецификациях [client-runtime-efficiency](specs/client-runtime-efficiency/spec.md) и [space-context-ui](specs/space-context-ui/spec.md).

Текущее состояние затрагиваемых подсистем `megabrain-client`:
- **Хранилище курсоров (`src/main/gateway/cursor-store.ts`, `src/main/gateway/connection.ts`, `src/main/core.ts`, `src/main/main.ts`):** `fileMultiCursorStore` вызывает `persist()` (`mkdir` + `writeFile("${file}.tmp")` + `rename`) синхронно на каждый вызов `set`/`setFor`/`clear`/`clearFor`. В `GatewayConnection.process` `this.cursorStore.setFor(streamKey, cursor)` вызывается на каждое стриминговое событие, включая каждый токен `assistant.delta`, что при 1000-токенном ответе создаёт 1000 полных перезаписей файла и блокирует последовательную очередь `this.queue`. Кроме того, фиксированное имя `${file}.tmp` уязвимо к гонке при перекрытии записей.
- **Загрузка превью и вложений (`src/main/space-actions.ts`, `src/preload/preload.ts`):** `SpaceActions.readMarkdown` и `SpaceActions.readText` вызывают `this.download(path, spaceId)` без третьего аргумента `maxBytes`, поэтому используется `MAX_DOWNLOAD = 200 * 1024 * 1024`; внутри `download` вызывается `await res.arrayBuffer()` до проверки `MAX_PREVIEW = 2 * 1024 * 1024`, что позволяет загрузить в RAM до 200 МБ при отсутствии `Content-Length`. В `src/preload/preload.ts` функция `attachDroppedFiles` сначала вызывает `await f.arrayBuffer()`, и только потом проверяет `data.byteLength <= 50 * 1024 * 1024`.
- **Холостая нагрузка UI (`renderer/lib/smooth-scroll.ts`, `renderer/components/ui/spring-logo.tsx`, `renderer/components/app.tsx`):** `useSmoothScroll` запускает бесконечный `requestAnimationFrame` на всё время жизни смонтированного скролл-контейнера; в сайдбаре (`app.tsx`) рендерятся `<SpringLogo compact />` и `<VideoWordmark compact />`, каждый из которых монтирует `<video src="/media/login-wave.mp4" autoPlay muted loop playsInline />` (1.2 МБ MP4), заставляя декодер Chromium работать постоянно.
- **Локальные схемы (`src/shared/context.ts`, `src/shared/quotas.ts`):** из-за закреплённой версии `@megabrain/contracts` `v0.1.0` клиент поддерживает локальные копии схем, в которых накопились расхождения с каноническим `@megabrain/contracts`: `departmentName: z.string().min(1).max(200).optional()` (вместо `max(200)` без `min(1)` в `CitationRef`, `NamedContextSummary`, `ActiveContextChip`), `QuotaExceededDetail.remaining: z.number().int().nonnegative()` (вместо `z.literal(0)`), а также опциональное поле `NamedContextSummary.expired`, отсутствующее в каноническом контракте.

Неизменные инварианты клиента:
- Любое встроенное превью файла открывается строго в правой сплит-панели `w-[60%]` (`AGENTS.md`), без `role="dialog"`, `fixed inset-0` и попапов.
- Строгая CSP `src/main/csp.ts` (`style-src 'self'`) не меняется; inline-атрибуты `style="..."` запрещены.
- Локаль на 9 языках + RTL (`border-s`/`ms-*`/`ps-*`, `pnpm i18n:keys --check`), ноль ML-жаргона.
- Сессионный токен никогда не покидает главный процесс; сервер считается потенциально скомпрометированным.

## Goals / Non-Goals

**Goals:**
- Снизить дисковые операции записи курсоров во время стриминга с O(числа токенов) до ~1–2 записей в секунду без потери надёжности восстановления после перезапуска или сбоя.
- Исключить пиковую буферизацию > 2 МБ при открытии текстового/Markdown-превью и > 50 МБ при перетаскивании/вставке файлов в preload.
- Убрать постоянное потребление CPU/GPU в простое от бесконечного `requestAnimationFrame` и фоновых MP4-декодеров в сайдбаре.
- Устранить 3 активных расхождения клиентских Zod-схем контекста и квот с `@megabrain/contracts` до полномасштабной миграции пакетов на этапе 3.

**Non-Goals:**
- Коалесценция IPC-дельт и изоляция React-рендера стриминга (Этап 2).
- Добавление LRU-кэша скачиваний в `SpaceActions` или перенос парсинга в `ExecutorHost` (Этап 2).
- Обновление `@megabrain/contracts` до `0.2.0` и удаление зеркалируемых файлов `src/shared/` (Этап 3).
- Изменение `src/main/csp.ts` или добавление новых IPC-каналов в `MAIN_INVOKE`.

## Decisions

### 1. Дебаунс и сериализованная атомарная запись в `fileMultiCursorStore`

- **Интерфейс `MultiCursorStore` (`src/main/gateway/cursor-store.ts`):**
  - Добавить опциональный метод `flush?(): Promise<void>` (реализованный в `fileMultiCursorStore` и no-op в `memoryMultiCursorStore` и адаптере `asMultiCursorStore`) и опцию конструктора `debounceMs = 750` (в допустимом диапазоне `500–1000 мс`, с возможностью задать меньшее значение в unit-тестах или использовать fake timers).
  - При `set`/`setFor`/`clear`/`clearFor`: обновление `Map<string, string>` в памяти происходит немедленно (чтобы `get`/`getFor` всегда возвращали актуальное значение без задержки), выставляется флаг `dirty = true` и планируется один `setTimeout` на `debounceMs` (с `.unref?.()`, чтобы таймер сам по себе не удерживал процесс Node.js).
  - При `flush()`: немедленно очищается активный таймер, и, если `dirty === true`, запускается (или ожидается) сериализованный цикл записи: пока во время текущей I/O-операции приходят новые изменения, `dirty` снова становится `true` и после завершения текущей записи выполняется ровно одна финальная запись актуального снимка.
  - **Атомарность и уникальность `.tmp`:** временный файл формируется как `${file}.${process.pid}.${++tmpSeq}.tmp`, записывается с `{ mode: 0o600 }`, затем переименовывается в `file` (`rename`). При ошибке записи временный файл удаляется через `unlink(...).catch(() => undefined)`, `dirty` сохраняется для следующей попытки.
  - **Кэширование создания каталога:** `mkdir(dirname(file), { recursive: true })` выполняется один раз на экземпляр хранилища (с повтором при `ENOENT`).
- **Точки немедленного сброса (`src/main/gateway/connection.ts`, `src/main/core.ts`, `src/main/main.ts`):**
  - В `GatewayConnection.process`: для `assistant.delta` и промежуточных событий используется отложенный `setFor`; при `stream.snapshot`, `assistant.message`, `run.finished`, `run.failed`, `quota.exceeded`, `thread.message` (финальных контрольных точках), а также при `stop()` вызывается `await this.cursorStore.flush?.()`.
  - В `Core.stop()` / `logout()` и на событии `app.on("before-quit")` в `src/main/main.ts` вызывается `await core.flushCursors()` (с защитой по таймауту 2 с, чтобы завершение приложения не зависало при проблемах ФС).

**Альтернативы:**
- Использовать SQLite/WAL для хранения курсоров — **отвергнуто**: добавляет нативную зависимость и избыточно для карты до 200 строковых курсоров.
- Ограничиться только `debounceMs` без `flush()` на `before-quit` и контрольных точках — **отвергнуто**: при закрытии приложения сразу после завершения ответа курсор последнего сообщения мог бы не сохраниться, вызывая повторную доставку событий.

### 2. Потоковое ограничение `download()` и ранняя проверка `f.size` в preload

- **Потоковое чтение в `SpaceActions.download(path, spaceId, maxBytes)` (`src/main/space-actions.ts`):**
  - В `readMarkdown` и `readText` передавать `this.download(path, spaceId, MAX_PREVIEW)` вместо значения по умолчанию `MAX_DOWNLOAD` (`200 МБ`).
  - Внутри `download`: сохранять быструю проверку заголовка `Content-Length > maxBytes` (отклонение до чтения тела), а при чтении тела использовать `res.body?.getReader()` с локальным `AbortController`, связанным с `AbortSignal.timeout(5 * 60_000)`.
  - Чанки `Uint8Array` накапливаются с подсчётом `totalBytes`; как только `totalBytes > maxBytes`, вызываются `reader.cancel()` и `controller.abort()`, и немедленно выбрасывается `SpaceFilesError("too_large", "file is too large")`. В тестовом окружении при отсутствии `res.body` (синтетический `Response` без стрима) сохраняется безопасный фолбэк с проверкой размера после `arrayBuffer()`.
- **Ранняя проверка в `attachDroppedFiles` (`src/preload/preload.ts`):**
  - Вынести константу `MAX_DROPPED_FILE_BYTES = 50 * 1024 * 1024`.
  - До вызова `await f.arrayBuffer()` проверять `if (typeof f.size === "number" && f.size > MAX_DROPPED_FILE_BYTES) continue;`, сохраняя также повторную проверку `data.byteLength <= MAX_DROPPED_FILE_BYTES` после чтения (на случай неточного `File.size`).

**Альтернативы:**
- Полагаться только на заголовок `Content-Length` — **отвергнуто**: сервер считается потенциально скомпрометированным (`docs/architecture.md`), а chunked-ответы часто вообще не содержат `Content-Length`.

### 3. On-demand `requestAnimationFrame` в `useSmoothScroll` и устранение фонового `<video>` в сайдбаре

- **`renderer/lib/smooth-scroll.ts`:**
  - Убрать безусловный бесконечный `requestAnimationFrame(loop)` при монтировании.
  - Хранить флаг `running` и идентификатор `raf`. Ввести функцию `start()`, планирующую кадр только если `!running`.
  - Внутри `loop(time)`: вызывать `l.raf(time)`, затем проверять активность прокрутки: если `l.isScrolling` истинно или `Math.abs(l.velocity) >= 0.01` или `Math.abs(l.targetScroll - l.animatedScroll) >= 0.5`, планировать следующий кадр; иначе обнулять `raf = 0`, `running = false` и останавливать цикл.
  - Запускать `start()` по событиям `wheel` / `touchmove` на контейнере (пассивный слушатель `{ passive: true }`), по событию `scroll` экземпляра Lenis и через обёртку над `l.scrollTo(...)`, чтобы программный скролл (переход к сообщению/цитате) также плавно отрабатывал и затем засыпал.
  - При `document.visibilitychange` (`document.hidden === true`) останавливать активный `raf` до возвращения фокуса; при размонтировании очищать все слушатели и `cancelAnimationFrame`.
- **`SpringLogo` и `VideoWordmark` (`renderer/components/ui/spring-logo.tsx`, `renderer/components/app.tsx`):**
  - В режиме `compact={true}` (постоянно видимый сайдбар на рабочем экране) НЕ рендерить `<video src="/media/login-wave.mp4">` вообще: использовать лёгкий статический многослойный CSS-градиент (определённый классами Tailwind/CSS в `globals.css`, 0 inline `style="..."`), сохраняя визуальный стиль бренда и интерактивный клик по `SpringLogo` при нулевой нагрузке декодера видео.
  - В полноразмерном режиме экрана входа (`compact={false}`) подключать `ref` на `<video>`: при `prefers-reduced-motion: reduce` не рендерить `<video>` (показывать статический градиент), а при скрытии документа (`visibilitychange`) или выходе из viewport (`IntersectionObserver`) вызывать `video.pause()` и возобновлять `video.play().catch(() => {})` при возвращении видимости.

**Альтернативы:**
- Оставить `<video>` в сайдбаре и только уменьшить `playbackRate` — **отвергнуто**: даже замедленное зацикленное MP4-видео держит аппаратный/программный видеодекодер Chromium и GPU-композитор постоянно активными.
- Полностью удалить `lenis` и заменить на CSS `scroll-behavior: smooth` — **отвергнуто**: сломает программное API `lenis.current?.scrollTo(...)` и существующие ожидания плавности прокрутки; on-demand RAF полностью устраняет холостой CPU без регрессий UX.

### 4. Выравнивание локальных Zod-схем контекста и квот

- **`src/shared/context.ts`:**
  - В `CitationRef`, `NamedContextSummary` и `ActiveContextChip` заменить `departmentName: z.string().min(1).max(200).optional()` на `departmentName: z.string().max(200).optional()` (точное совпадение с `@megabrain/contracts`).
  - В компонентах отображения (`context-meta-badges.tsx`, `context-bar.tsx`, `space-contexts.tsx`) убедиться, что `departmentName?.trim()` используется как условие показа бейджа отдела, чтобы `""` не рисовал пустую пилюлю.
  - В `NamedContextSummary` сохранить `expired: z.boolean().optional()` (обратная совместимость со старыми тестами и сервером) и гарантировать, что во всех местах рендера статус просроченности вычисляется через единый хелпер `isContextExpired(item.expiresAt, item.expired)`, корректно работающий когда сервер опускает `expired` (как в каноническом `@megabrain/contracts`).
- **`src/shared/quotas.ts`:**
  - В `QuotaExceededDetail` выровнять `remaining: z.literal(0)` (точное совпадение с `@megabrain/contracts`), а `departmentName` задать как `z.string().max(200).optional()`, обновив при необходимости фикстуры юнит-тестов, где передавались произвольные числа в `remaining`.

**Альтернативы:**
- Уже на этапе 1 переключиться на `@megabrain/contracts` `0.2.0` — **отвергнуто**: выпуск и тестирование пакета `0.2.0` с удалением ~1756 LOC зеркал требует координации с `megabrain-core` и вынесено в этап 3; точечное выравнивание на этапе 1 закрывает живой дрейф немедленно и без риска.

## Risks / Trade-offs

- **[Потеря последнего дельта-курсора при аварийном завершении процесса `SIGKILL` в окне 500–1000 мс]** → Митигация: на критических границах (`stream.snapshot`, `assistant.message`, `run.finished`, `run.failed`, `quota.exceeded`, `before-quit`) вызывается немедленный `flush()`; при `SIGKILL` посреди стриминга шлюз безопасно переотправит последние ~500 мс событий, а дедупликация `seenByStream` предотвратит дубли.
- **[Конкурентный `flush()` и отложенный таймер в `cursor-store.ts`]** → Митигация: единый сериализованный цикл `writeChain` + флаг `dirty` + уникальное имя `.tmp` (`${file}.${pid}.${seq}.tmp`) гарантируют строгий порядок записей и отсутствие `ENOENT` на `rename`.
- **[Нестандартные моки `fetch` в существующих unit-тестах без `ReadableStream` в `res.body`]** → Митигация: если `res.body?.getReader` отсутствует, `download()` безопасно откатывается на `res.arrayBuffer()` с проверкой `buf.byteLength > maxBytes`; для реального сетевого стрима используется потоковое чтение с немедленной отменой.
- **[Прекращение плавного скролла при программном `lenis.current.scrollTo(...)`, если RAF остановлен]** → Митигация: перехват `scrollTo` и подписка на событие `scroll` Lenis автоматически пробуждают цикл RAF и вновь останавливают его после затухания скорости `< 0.01`.
- **[Существующие тесты `quotas`, передающие `remaining > 0` в `QuotaExceededDetail`]** → Митигация: при реализации этапа 1 проверить и при необходимости актуализировать тестовые фикстуры квот на `remaining: 0` (соответственно каноническому контракту `quota_exceeded`).

## Migration Plan

1. Обновить `src/main/gateway/cursor-store.ts`, `connection.ts`, `core.ts`, `main.ts` — миграция формата файла курсоров на диске не требуется (формат JSON `{ format: 1, cursors }` сохраняется полностью).
2. Обновить потоковое чтение в `src/main/space-actions.ts` и раннюю проверку размера в `src/preload/preload.ts`.
3. Обновить `renderer/lib/smooth-scroll.ts`, `renderer/components/ui/spring-logo.tsx`, `renderer/components/app.tsx`.
4. Выровнять схемы в `src/shared/context.ts` и `src/shared/quotas.ts` и проверить рендер пустого `departmentName` и отсутствующего `expired`.
5. Откат любого из 4 блоков независим (через `git revert` соответствующего коммита) и не требует миграции пользовательских данных.
