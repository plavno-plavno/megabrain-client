# Отчёт о проверке: `collaborative-spaces` (`megabrain-client`)

Дата проверки: 2026-12-10

## 1. Автоматические проверки (`megabrain-client`)

Все проверки выполнены после финальных правок:

| Проверка | Команда | Результат |
|---|---|---|
| TypeScript | `pnpm typecheck` | exit 0 (0 ошибок) |
| ESLint | `pnpm lint` | exit 0 (0 ошибок) |
| Словари локализации | `node scripts/i18n-keys.mjs --check` | exit 0 (`253/253` ключей во всех 8 локалях: `en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) |
| Модульные и компонентные тесты | `pnpm test` (`vitest run --project unit --project component`) | exit 0 (`24` файла, `160` тестов пройдено, 0 пропусков) |
| Интеграционные тесты | `pnpm test:int` (`vitest run --project integration`) | exit 0 (`5` файлов, `62` теста пройдено, 0 пропусков) |
| Поверхность `preload` / документация | `src/shared/architecture-doc.test.ts` (в `pnpm test`) | exit 0 (`2/2` тестов) |
| Сборка Electron + Next.js | `pnpm build` | exit 0 (`4` страницы, CSP-хэши, `main.cjs` и `preload.cjs`) |
| Electron E2E (`flows`, `no-listen`, `shell`, `spaces`) | `pnpm exec playwright test` | exit 0 (`23/23` тестов пройдено за `15.5s`, 0 пропусков) |
| Покрытие сценариев OpenSpec | `MB_CHANGE=collaborative-spaces node scripts/scenario-coverage.mjs --list` | exit 0 (`scenarios 29, covered 29, uncovered 0`) |

## 2. Проверка на живом стенде (`megabrain-cortex` + `megabrain-core`)

Проверено на запущенных процессах стенда (`megabrain-cortex` на `http://127.0.0.1:3100`, шлюз `megabrain-core` на `ws://127.0.0.1:18443/v1/connect`):

- **E2E-SP-1 (пространство и участники через Cortex REST API):** успешно создано пространство `POST /api/v1/spaces` (роль `owner`), добавлен участник `user:2` с ролью `editor`, обновлена роль до `viewer`, прочитана карточка `GET /api/v1/spaces/:id`.
- **E2E-SP-2 (файлы пространства через шлюз):** `files.list` с `spaceId` вернул `files.listing` (`0` файлов). `files.upload` с тем же `spaceId` вернул ошибку стенда `not_found (space does not exist)`, так как в `dev-stack` при создании пространства через Cortex строка `shared:<spaceId>` не инициализируется автоматически в базе `megabrain_space` (`http://127.0.0.1:18480`). Полный цикл загрузки, скачивания и удаления с `spaceId` и `author.user` / `author.agent` проверен автотестами в `src/main/space-files.test.ts`, `renderer/components/space-files.test.tsx` и `test/e2e/spaces.e2e.ts`.
- **E2E-SP-3 (треды и переписка без агента):** `threads.create` (`thr_*`), `threads.list`, `space.subscribe` и `user.message` с `spaceId`/`threadId` без `mentions` успешно доставлены; шлюз транслировал `thread.message` с `author: { kind: "user", id: "user:1", name: "user:1" }` без запуска LLM (`aiTriggered=false`). Вызов `@sales-report` с `mentions: ["agent:sales-report"]` и потоковой карточкой артефакта подтверждён в `renderer/components/space-thread.test.tsx` и `test/e2e/spaces.e2e.ts`.
- **E2E-SP-4 (согласование пространства и роль `viewer`):** контекст пространства/треда/инициатора в `ApprovalQueue` + `ApprovalScreen`, а также блокировка действий для `viewer` проверены модульно, компонентно и в Electron E2E (`e2e-spaces-4`, `e2e-spaces-5`).
- **E2E-SP-5 (переподключение по курсору, отписка и удаление участника):** переподключение к живому шлюзу с `space.subscribe(..., cursor)` и `space.unsubscribe`, а также удаление участника `DELETE /api/v1/spaces/:id/members/2` выполнены успешно (при этом на живом Fastify/Cortex выявлен и исправлен баг `CortexApi.call` — заголовок `content-type: application/json` теперь добавляется только при наличии `body`, иначе Fastify отклонял `DELETE` с кодом 400). Повторное воспроизведение событий по независимым курсорам и реакция на `space.member_removed` также подтверждены в `src/main/core.spaces.test.ts`.

## 3. Ручные проверки (`test-plan.md`)

1. **Вёрстка окна согласования с длинными названиями (`> 80` символов):** дополнительно проверена в реальном Electron-окне согласования (`e2e-spaces-4` в `test/e2e/spaces.e2e.ts`) — значения «Пространство», «Тред» и «Инициатор» переносятся без горизонтального обрезания, а кнопка подтверждения остаётся полностью внутри границ окна (`560x600`).
2. **Системный drag-and-drop из файлового менеджера ОС в тред пространства:** обработка путей `space.attachPaths` (с контекстом `spaceId` и `streamKey`) и `onDrop` в `SpaceThreadView`/`SpaceFilesPage` проверена автотестами (`src/main/space-files.test.ts`, `src/shared/ipc.test.ts`); сам жест перетаскивания из внешнего проводника ОС (через системный `webUtils.getPathForFile`) остаётся на ручную приёмочную проверку на целевых ОС.

## 4. Состояние OpenSpec

- `openspec validate "collaborative-spaces" --strict` — пройдено без ошибок.
- Все 11 задач в `tasks.md` выполнены и отмечены `[x]`.
