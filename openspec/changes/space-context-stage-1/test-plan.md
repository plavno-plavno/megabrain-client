# Test Plan: Контекст и цитаты в чате — Этап 1 (`megabrain-client`)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Модульные тесты (unit)** | Парсинг `citations[]` и `context.indexing` в `applyDialogEvent` / `withExtensions`, безопасный рендер чипов `[1]` и XSS-защита в `markdown.tsx`, постраничный `extractPdfPages` (`mergePages: false`), передача `originThreadId` в `SpaceFiles.upload`, `architecture-doc.test.ts`, `pnpm i18n:keys --check`. | Vitest (`pnpm test`), без Electron. | Каждый коммит, CI. |
| **Компонентные тесты UI** | `CitationList`, `PdfPagesPreviewPane` (переход на `anchor.page`, навигация по страницам, `<mark>` подсветка), `CodeEditor` (`jumpToLine`), бейджи статуса индексации, предупреждение `untrusted_context` в `/approval`. | Vitest + Testing Library / jsdom. | Каждый коммит, CI. |
| **Electron E2E** | Клик по цитате `[1]` в треде Space открывает `[data-testid="file-preview-pane"]` шириной `w-[60%]` (0 модалок `[role="dialog"]`), чат слева интерактивен, отображается стр. 4 PDF без нарушений CSP; загрузка файла передаёт `originThreadId` и обновляет бейдж `indexing → ready`; окно `/approval` показывает баннер `untrusted_context`. | Playwright + Electron (`pnpm test:e2e`), мок шлюза. | CI, перед релизом. |

## Исполнители

- Разработка и прогон модульных, компонентных и Playwright-тестов — команда/агент реализации change `space-context-stage-1`.
- Финальная приёмка — владелец продукта после зелёного CI и визуальной проверки 60%-сплита.

## Матрица трассировки

### space-context-ui

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Безопасные цитатные чипы и блок «Источники» в ответах агента | 2 | unit, component, Electron E2E | 2.1, 2.2, 4.1 |
| Якорное открытие источников строго в правой 60% сплит-панели (`FilePreviewPane`) | 3 | unit, component, Electron E2E | 1.2, 3.1, 3.2, 3.3, 4.1 |
| Передача `originThreadId` и реактивные бейджи статуса индексации | 1 | unit, component, Electron E2E | 1.2, 2.3, 4.1 |
| Понятное предупреждение при согласовании `untrusted_context` | 1 | component, Electron E2E | 2.4, 4.1 |
| Полнота локализации (9 языков + RTL) и актуальность `docs/architecture.md` | 1 | unit (`i18n:keys`, `architecture-doc.test.ts`) | 1.1, 1.2, 3.4 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальная проверка читаемости 60% сплит-панели PDF и цитат в светлой/тёмной теме и RTL (`ar`) | Субъективная оценка типографики и отступов | Открыть клиент в Dark/Light и `ar`, кликнуть по цитате PDF и убедиться в корректном сплите (`rtl:flex-row-reverse`), читаемости цитат и отсутствии скролл-артефактов. |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Перетаскивание PDF в тред Space → вопрос → клик по цитате `[1]` | `megabrain-client`, `megabrain-core`, `megabrain-cortex` | На чипе файла статус переходит `Индексируется → Готово к поиску`, ответ агента содержит `[1]` и «Источники», клик открывает правую 60%-панель на нужной странице PDF с подсветкой фрагмента. |

## Критерии приёмки

- Все 8 сценариев спецификации `space-context-ui` покрыты проходящими тестами (0 падений, 0 нарушений CSP в консоли Electron).
- Подтверждено соблюдение правила `AGENTS.md`: `[data-testid="file-preview-pane"]` имеет ширину `w-[60%]`, `[role="dialog"]` для превью отсутствует.
- `pnpm i18n:keys --check`, `vitest src/shared/architecture-doc.test.ts`, `pnpm build`, `pnpm lint`, `pnpm test` и Playwright E2E проходят без ошибок.

## Данные и стенды

- Мок WS-шлюза в Playwright-тестах (события `assistant.message` с `citations[]`, `context.indexing`, RPC `context.blocks`, `approval.request` с `reason: "untrusted_context"`) + фикстура 5-страничного PDF.
