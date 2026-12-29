# Test Plan

План проверки и приёмки change `perf-commonize-stage-3` в `megabrain-client`. Каждый из 10 сценариев спецификации `client-module-commonization` является критерием приёмки и покрывается автотестом с названием вида `client-module-commonization: <название сценария>` (проверяется скриптом `MB_CHANGE=perf-commonize-stage-3 pnpm coverage:scenarios`), дополненным регрессией всех существующих наборов тестов и ручной визуальной проверкой 6 панелей превью в RTL.

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Модульные (М) | Валидация сообщений шлюза напрямую схемами `@megabrain/contracts@0.2.0` (отсутствие `withExtensions()` и локальных зеркал), lossless round-trip / импорт / защита от ZIP-бомб через `@megabrain/docx-kit@0.2.0` (отсутствие `src/shared/docx-kit/`), общий табличный парсер и кириллический slugifier (отсутствие локального `CYR_MAP`), `GatewayRpcChannel` (корреляция, таймауты, `disconnect`, `instanceof` ошибок без утечек таймеров), `src/shared/paths.ts` (`isPreviewablePath` и 7 хелперов), `renderer/lib/format.ts` (кэширование `Intl`, роли, статусы), `renderer/lib/ipc-errors.ts` (единый маппинг кодов) | Vitest (`--project unit`, Node.js) | Каждый коммит, CI |
| Компонентные (К) | `PreviewPaneShell` для всех 6 панелей превью (`w-[60%]`, логический `border-s`, 0 физических `border-l`, 0 `[role="dialog"]`/`fixed inset-0`, 0 inline `style="..."`), `PageBuildPane` с `usePagePreviewOccluded()` при нажатии `Escape`, общие модули `renderer/components/chat/` в личном диалоге и треде Space (отправка, вложения, `<ContextBar>`, цитаты, сохранение состояния композера), перевод 22 тестовых файлов на типизированный `renderer/test-utils/mock-megabrain.ts` | Vitest (`--project component`, jsdom + Testing Library) | Каждый коммит, CI |
| Интеграционные (И) | Полная регрессия поверх mock-шлюза `megabrain.v1`: `GatewayConnection` без `withExtensions()`, `SpaceFiles` / `SpacesService` / `Conversations` / `WorkspaceSearch` на `GatewayRpcChannel`, сквозной DOCX round-trip и табличный разбор через `ExecutorHost` с пакетами `0.2.0` | Vitest (`--project integration`) + mock-шлюз `megabrain.v1` | Каждый коммит, CI |
| Безопасность, бандл и контракты (Б) | Отсутствие `src/shared/docx-kit/`, `withExtensions` и локальных копий `CYR_MAP`; отсутствие `@tiptap-pro/*` в `package.json`; сохранение сокращённого стартового JS-чанка этапа 2 (без утечки `jszip`/`docx`/`@codemirror` в стартовый чанк); неизменность `src/main/csp.ts` и `src/preload/page-preview-preload.ts`; `src/shared/ipc.test.ts`, `src/shared/architecture-doc.test.ts`, `pnpm i18n:keys --check`; `0` физических `border-l` в 6 панелях превью | Vitest, `pnpm i18n:keys --check`, проверка `renderer/out/` после `pnpm build:renderer`, Playwright CSP-проверки | Каждый коммит, CI |
| e2e приложения (Э) | Реальный Electron `45.7.0` против mock-шлюза: поочерёдное открытие всех 6 видов превью в правой 60% сплит-панели (`w-[60%]`, 0 `[role="dialog"]`, 0 inline `style="..."`, восстановление ширины при закрытии), `Escape` в `PageBuildPane` при открытой палитре `Cmd/Ctrl+K`, идентичный цикл работы в личном диалоге и треде Space, полный регрессионный прогон всех существующих e2e-наборов (`docx-editor`, `workspace-search`, `space-context-stage*`, `perf-stage2`) с 0 нарушений CSP | Playwright для Electron + mock-шлюз | CI перед слиянием |
| Сквозные со стендом (С) | Совместный прогон с реальными `megabrain-core` (на `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0`) и `megabrain-cortex`: сквозная совместимость всех WS-событий, DOCX round-trip с агентом `doc.read@1`/`doc.edit@1`, табличные цитаты и шаринг контекстов | Стенд `megabrain-core` + `megabrain-cortex` + `megabrain-client` | Перед приёмкой этапа |
| Ручные (Р) | Визуальный осмотр всех 6 панелей предпросмотра на базе `PreviewPaneShell` и обоих экранов чата (`Dialog` и `SpaceThreadView`) в светлой/тёмной теме и RTL (`ar`, `ur`) на предмет корректного разделителя `border-s` и отсутствия визуальных сдвигов | Чек-лист на Linux / macOS | Перед приёмкой этапа |

## Исполнители

- **Автотесты (М, К, И, Б, Э):** разрабатываются и поддерживаются разработчиками `megabrain-client` в рамках групп задач `tasks.md`; выполняются автоматически в CI.
- **Сквозные и ручные проверки (С, Р):** проводятся командой разработки совместно с владельцами `megabrain-core` и `megabrain-cortex`; приёмку подписывает технический руководитель после зелёного CI, подтверждения сокращения дублированного кода и 100% покрытия сценариев.

## Матрица трассировки

### client-module-commonization

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Переход на @megabrain/contracts 0.2.0 и @megabrain/docx-kit 0.2.0 без локальных форков | 3 | М, И, Б, С | 1.1, 1.2, 1.3, 4.1, 4.2 |
| Единая оболочка 60% превью PreviewPaneShell и общие модули чата | 4 | К, Б, Э, Р | 2.1, 2.2, 2.3, 4.1, 4.2 |
| Унификация GatewayRpcChannel, утилит путей/форматирования/ошибок IPC и тестового мока | 3 | М, К, И, Б | 3.1, 3.2, 3.3, 4.1 |

Итого по `perf-commonize-stage-3`: **3 требования, 10 сценариев**; требований без уровня теста или без задачи нет.

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальная проверка всех 6 панелей `PreviewPaneShell` и обоих чатов в RTL (`ar`, `ur`) и светлой/тёмной теме | Оценка визуального баланса границ `border-s`, отступов шапки, кнопок действий и переходов открытия/закрытия сплит-панели в 2 темах и 2 направлениях письма требует визуального осмотра | Переключить язык на `ar` и `ur`, открыть по очереди Markdown/код, PDF, изображение, таблицу, DOCX и `PageBuildPane` из личного диалога и треда Space; убедиться в корректном логическом разделителе со стороны чата, отсутствии обрезаний и восстановлении 100% ширины чата после закрытия |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| E2E-S3-1. Полный межрепозиторный паритет `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0` | клиент, core, cortex | Все потоковые события, цитаты, квоты, контексты, таблицы и `.docx` артефакты валидируются и редактируются напрямую каноническими пакетами `0.2.0` без локальных форков и без `withExtensions()` |
| E2E-S3-2. Все 6 панелей на `PreviewPaneShell` и общие модули чата без регрессий | клиент, core | В личном диалоге и треде Space все 6 видов превью открываются справа шириной `w-[60%]` с `border-s` (0 `border-l`), 0 `[role="dialog"]`, 0 inline `style="..."`, 0 нарушений CSP; `Escape` в `PageBuildPane` при открытой палитре `Cmd/Ctrl+K` закрывает только палитру |
| E2E-S3-3. Устойчивость `GatewayRpcChannel` при обрывах связи и таймаутах | клиент, core | При разрыве WebSocket во время параллельных запросов `SpaceFiles`, `SpacesService`, `Conversations` и `WorkspaceSearch` все висящие промисы корректно завершаются типизированной ошибкой `offline` без утечки таймеров, а UI показывает унифицированное локализованное сообщение из `ipc-errors.ts` |

## Критерии приёмки

Change `perf-commonize-stage-3` готов к архивации при выполнении всех условий:

1. Все задачи в `tasks.md` выполнены и отмечены `[x]`.
2. `openspec validate "perf-commonize-stage-3" --strict` завершается с кодом `0` без предупреждений.
3. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm i18n:keys --check`, `pnpm build` и `pnpm e2e` завершаются с кодом `0` и `0` пропущенных тестов.
4. `MB_CHANGE=perf-commonize-stage-3 pnpm coverage:scenarios` подтверждает 100% покрытие всех 10 сценариев `client-module-commonization` (0 непокрытых).
5. **Количественные критерии устранения дублирования и сохранения инвариантов:**
   - В `package.json` подключены `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` (`0` пакетов `@tiptap-pro/*`).
   - Каталог `src/shared/docx-kit/` удалён (`0` файлов), функция `withExtensions` удалена (`0` упоминаний), локальные `CYR_MAP` удалены (`0` дублей в `src/` и `renderer/`).
   - Суммарное сокращение дублированного/зеркалируемого кода в `megabrain-client` составляет `>= 4 000 LOC`.
   - Все 6 панелей превью используют `PreviewPaneShell` (`0` физических `border-l`, `100%` используют `usePagePreviewOccluded()`, `0` `[role="dialog"]`/`fixed inset-0` для превью, `0` inline `style="..."`).
   - Все 4 RPC-сервиса `main` используют `GatewayRpcChannel`; все 22 тестовых файла рендерера используют `renderer/test-utils/mock-megabrain.ts` (`0` ad-hoc переопределений `globalThis.megabrain`).
   - Стартовый JS-чанк после `pnpm build:renderer` сохраняет достигнутое на этапе 2 сокращение (`>= 45%` от исходных `1.74 МБ`, без утечки `jszip`/`docx`/`@codemirror`).
   - `src/main/csp.ts` и `src/preload/page-preview-preload.ts` не изменены; `src/shared/architecture-doc.test.ts` и `src/shared/ipc.test.ts` проходят с кодом `0`.
6. Выполнены сквозные сценарии `E2E-S3-1` — `E2E-S3-3` и пункт раздела «Ручные проверки».

## Данные и стенды

- **Артефакты пакетов `0.2.0`:** верифицированные `.tgz`-сборки `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0` из `megabrain-core`.
- **Mock-шлюз (`test/mocks/mock-gateway.ts`):** поддержка всех 6 типов превью, симуляция разрыва WS и таймаута RPC для `GatewayRpcChannel`, полный набор фикстур `docx`, `table`, `pdf`, `image`, `markdown`, `page_progress`.
- **Интеграционный стенд:** `megabrain-core` (на пакетах `0.2.0`) + `megabrain-cortex` + `megabrain-client`.
