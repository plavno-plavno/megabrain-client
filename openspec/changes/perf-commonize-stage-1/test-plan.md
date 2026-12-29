# Test Plan

План проверки и приёмки change `perf-commonize-stage-1` в `megabrain-client`. Каждый из 12 сценариев спецификаций `client-runtime-efficiency` (9 сценариев) и `space-context-ui` (3 сценария) является критерием приёмки и покрывается автотестом с названием вида `<capability>: <название сценария>` (проверяется скриптом `MB_CHANGE=perf-commonize-stage-1 pnpm coverage:scenarios`) с закрытым списком ручных проверок профилирования и визуального регресса.

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Модульные (М) | Дебаунс `fileMultiCursorStore` (таймер 500–1000 мс, `flush()`, уникальные `.tmp`, права `0o600`, сериализация конкурентных сбросов), потоковая отмена `SpaceActions.download` при превышении `MAX_PREVIEW` без `Content-Length`, ранняя проверка `f.size` до `f.arrayBuffer()` в `preload`, выравнивание Zod-схем `CitationRef`/`NamedContextSummary`/`ActiveContextChip` (`departmentName: ""`) и `QuotaExceededDetail` (`remaining: 0`) | Vitest (`--project unit`, Node.js, fake timers) | Каждый коммит, CI |
| Компонентные (К) | On-demand `requestAnimationFrame` в `useSmoothScroll` (остановка при простое и скорости `< 0.01`, возобновление при `wheel`/`scrollTo`), отсутствие фонового `<video>` в компактном сайдбаре (`SpringLogo compact` / `VideoWordmark compact`), пауза видео экрана входа при `document.hidden` и `prefers-reduced-motion`, рендер цитат/карточек контекстов при `departmentName: ""` и отсутствующем `expired` с `expiresAt` в прошлом, сохранение 60% сплит-превью без `role="dialog"` и inline `style="..."` | Vitest (`--project component`, jsdom + Testing Library) | Каждый коммит, CI |
| Интеграционные (И) | Взаимодействие `GatewayConnection` + `fileMultiCursorStore` (коалесценция 50+ `assistant.delta` в `<= 1` запись за окно дебаунса и немедленный `flush()` на `stream.snapshot`/`assistant.message`/`quota.exceeded`/`stop()`) поверх локального mock-шлюза | Vitest (`--project integration`) + mock-шлюз `megabrain.v1` | Каждый коммит, CI |
| Безопасность и контракты (Б) | Неизменность `src/main/csp.ts` и `src/preload/page-preview-preload.ts`, отсутствие новых/незадокументированных каналов IPC (`ipc.test.ts`, `architecture-doc.test.ts`), полнота всех 8 словарей локализации (`pnpm i18n:keys --check`), отсутствие inline `style="..."` и утечки токена в renderer | Vitest (`ipc.test.ts`, `architecture-doc.test.ts`), `pnpm i18n:keys --check`, Playwright CSP-проверки | Каждый коммит, CI |
| e2e приложения (Э) | Реальный Electron `45.7.0` против mock-шлюза и mock-cortex: стриминг ответа без дисковой бури курсоров, открытие текстового/Markdown превью `<= 2 МБ` в правой 60% сплит-панели (`w-[60%]`, 0 `[role="dialog"]`, 0 inline `style="..."`) и корректная ошибка `too_large` для > 2 МБ, отсутствие активного `<video>` в сайдбаре, 0 ошибок CSP и консоли | Playwright для Electron + mock-шлюз | CI перед слиянием |
| Сквозные со стендом (С) | Совместный прогон с реальными `megabrain-core` и `megabrain-cortex`: приём цитат и контекстов с `departmentName: ""` и без поля `expired`, обработка события `quota.exceeded` с `remaining: 0`, восстановление стриминга по курсору после перезапуска клиента | Стенд `megabrain-core` + `megabrain-cortex` + `megabrain-client` | Перед приёмкой этапа |
| Ручные (Р) | Профилирование холостого CPU/GPU в Electron DevTools / системном мониторе ОС (0–1% CPU в простое, отсутствие активного медиадекодера в сайдбаре) и визуальная проверка логотипа/словознака в светлой/тёмной теме и RTL (`ar`, `ur`) | Чек-лист на Linux / macOS | Перед приёмкой этапа |

## Исполнители

- **Автотесты (М, К, И, Б, Э):** разрабатываются и поддерживаются разработчиками `megabrain-client` в рамках соответствующих групп задач `tasks.md`; запускаются автоматически в CI.
- **Сквозные и ручные проверки (С, Р):** проводятся командой разработки и QA совместно с владельцами `megabrain-core` и `megabrain-cortex`; приёмку подписывает технический руководитель после зелёного CI и 100% покрытия сценариев.

## Матрица трассировки

### client-runtime-efficiency

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Дебаунс сохранения курсоров Gateway без записи на диск на каждый токен | 3 | М, И, Э | 1.1, 1.2, 4.1 |
| Потоковое ограничение размера превью и проверка размера вложений до чтения в память | 3 | М, К, Э | 2.1, 2.2, 4.1 |
| Остановка холостого цикла requestAnimationFrame и снижение фоновой видео-нагрузки | 3 | К, Б, Э, Р | 3.1, 3.2, 4.1, 4.2 |

### space-context-ui

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Выравнивание локальных схем departmentName, QuotaExceededDetail и NamedContextSummary | 3 | М, К, С | 3.3, 4.1, 4.2 |

Итого по `perf-commonize-stage-1`: **4 требования, 12 сценариев**; требований без уровня теста или без задачи нет.

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Профилирование холостого CPU/GPU процесса renderer в Electron | Реальное потребление CPU/GPU и активность аппаратного декодера видео зависят от ОС, GPU-драйвера и композитора Chromium и не измеряются достоверно в jsdom | Запустить собранный Electron (`pnpm start`), войти в приложение, оставить открытым основной экран с сайдбаром без взаимодействия на 60 с; проверить в Chromium Task Manager / DevTools Performance отсутствие постоянных `Animation Frame Fired` и потребление CPU `< 1%` |
| Визуальный осмотр статического логотипа/словознака в сайдбаре (светлая/тёмная тема и RTL `ar`/`ur`) | Визуальная эквивалентность CSS-градиента с брендовым стилем в 2 темах и при RTL-отражении оценивается глазами | Проверить компактный и развёрнутый сайдбар на экране чата и полноразмерный экран входа в светлой/тёмной темах и при локали `ar`/`ur` |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| E2E-S1-1. Стриминг ответа и восстановление курсора после перезапуска | клиент, core | Во время 500-токенного ответа файл курсоров перезаписывается `<= 5` раз вместо 500; по завершении хода (`assistant.message`) и на `before-quit` последний курсор зафиксирован на диске, после перезапуска клиент продолжает поток с точного курсора без дублей |
| E2E-S1-2. Отказ на превью > 2 МБ и нормальное 60%-превью <= 2 МБ | клиент, core | Попытка открыть Markdown/текст размером > 2 МБ немедленно завершается ошибкой `too_large` без всплеска памяти; файл `<= 2 МБ` открывается в правой 60% сплит-панели (`w-[60%]`, 0 `[role="dialog"]`, 0 inline `style="..."`, 0 нарушений CSP) |
| E2E-S1-3. Приём контекстных данных и квот без дрейфа контрактов | клиент, core, cortex | Ответ с `CitationRef`/`NamedContextSummary` с `departmentName: ""` и без поля `expired` (но с `expiresAt` в прошлом) корректно рендерится с пометкой «Устарело» без пустого тега отдела; событие `quota.exceeded` с `remaining: 0` корректно блокирует композер до `resetsAt` |

## Критерии приёмки

Change `perf-commonize-stage-1` готов к архивации при выполнении всех условий:

1. Все задачи в `tasks.md` выполнены и отмечены `[x]`.
2. `openspec validate "perf-commonize-stage-1" --strict` завершается с кодом `0` без предупреждений.
3. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm i18n:keys --check`, `pnpm build` и `pnpm e2e` завершаются с кодом `0` и `0` пропущенных тестов.
4. `MB_CHANGE=perf-commonize-stage-1 pnpm coverage:scenarios` подтверждает 100% покрытие всех 12 сценариев (0 непокрытых).
5. Число записей файла курсоров на диск при серии из 50 `assistant.delta` за 300 мс составляет `<= 1` (вместо 50), пиковое чтение при отмене превью > 2 МБ не превышает `2 МБ + 1 сетевой чанк`, в простое `useSmoothScroll` планирует `0` кадров `requestAnimationFrame`, а в сайдбаре рендерится `0` активных `<video>`.
6. `src/main/csp.ts`, `src/preload/page-preview-preload.ts` и `src/shared/architecture-doc.test.ts` проходят без ослабления CSP, без inline `style="..."`, без утечки токена в renderer и с сохранением 60% сплит-превью (`w-[60%]`, 0 `[role="dialog"]`).
7. Выполнены сквозные сценарии `E2E-S1-1` — `E2E-S1-3` и оба пункта раздела «Ручные проверки».

## Данные и стенды

- **Mock-шлюз (`test/mocks/mock-gateway.ts`):** генерация серий из 50+ `assistant.delta` за 300 мс с последующим `assistant.message` и `stream.snapshot`; HTTP-хендлер потоковой отдачи файла 25 МБ без заголовка `Content-Length` для проверки немедленной отмены потока; фикстуры `CitationRef`/`NamedContextSummary` с `departmentName: ""` и без поля `expired`, а также `quota.exceeded` с `remaining: 0`.
- **Локальный Electron-стенд:** Playwright против собранного `dist/` и `renderer/out/` с проверкой консольных ошибок и нарушений CSP.
- **Интеграционный стенд:** `megabrain-core` + `megabrain-cortex` + `megabrain-client` на локальном контуре.
