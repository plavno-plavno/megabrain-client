# Test Plan: space-context-stage-2 (megabrain-client)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Unit-тесты main/shared** | `isImagePath`, декодирование `BMP`/PNG/JPEG/WebP/GIF в `SpaceActions.readPreview`, валидация `bbox` | Vitest (`src/main/*.test.ts`, `src/shared/*.test.ts`) | Каждый коммит, PR, CI |
| **Компонентные тесты (jsdom)** | `ImagePreviewPane` (зум, отсутствие inline `style="..."`, SVG `bbox`, «Распознанный текст», санитизация битого `bbox`), `PdfPagesPreviewPane` («Распознано со скана»), `CitationList` (image/message локации, ноль ML-жаргона), маршрутизация кликов в `w-[60%]` без `[role="dialog"]` | Vitest + Testing Library (`renderer/**/*.test.tsx`) | Каждый коммит, PR, CI |
| **Проверки i18n, типов, CSP и документации** | Полнота всех 9 словарей (`keys.json` + 8 локалей), TypeScript, ESLint, статический экспорт Next.js + генерация CSP-хэшей, актуальность `docs/architecture.md` | `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, `architecture-doc.test.ts` | Каждый коммит, PR, CI |
| **Electron Playwright E2E** | Реальный Electron-рендерер под строгой CSP (`style-src 'self'`, `worker-src 'none'`, `frame-src 'none'`): 60% сплит-превью изображения с SVG `bbox`, зум, «Распознанный текст», клик по PNG в Space Files, переход по цитате выжимки треда, `0` CSP-нарушений и `0` модалок `[role="dialog"]` | Playwright + Electron (`test/e2e/space-context-stage2.e2e.ts`) + `mock-gateway` | PR, перед приёмкой |

## Исполнители

- **Разработка и автотесты:** инженерная команда / AI-агент на этапе `openspec apply`.
- **Верификация и приёмка:** прогон всех уровней тестов (включая Electron Playwright E2E) + `openspec verify` + утверждение владельцем проекта перед архивацией.

## Матрица трассировки

### space-context-ui

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Встроенный просмотр изображений в 60% сплит-панели с зумом и SVG-подсветкой `bbox` | 4 | Unit, Component, E2E | 1.1, 1.2, 2.1, 3.2 |
| Сворачиваемая секция «Распознанный текст» и пометка сканированных страниц PDF без ML-жаргона | 2 | Component, i18n, E2E | 1.2, 2.2, 3.1, 3.2 |
| Отображение и якорная навигация для цитат изображений и выжимок тредов | 2 | Component, E2E | 2.2, 3.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальная читаемость SVG-рамки `bbox` и панели управления при масштабах `50%`–`300%` в светлой/тёмной теме и в RTL-локали (`ar`) | Требует визуальной экспертной оценки контраста и компоновки | Ручной осмотр собранного Electron-приложения со скриншотом на светлой/тёмной теме и в арабской локали |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Клик по цитате `[1]` с `anchor.kind === "image"` и `bbox` в треде Space | `megabrain-client` (+ `mock-gateway` / `megabrain-core`) | Справа открывается `FilePreviewPane` (`w-[60%]`, `0` `[role="dialog"]`), чат слева интерактивен, отображается `<svg data-testid="image-bbox-overlay">` с `<rect data-testid="image-bbox-rect">`, зум работает, «Распознанный текст» раскрывается, `0` ошибок CSP |
| Клик по изображению в Space Files / вложении | `megabrain-client` | Изображение открывается в 60% правой панели без вызова ОС, кнопка «Открыть в системе» доступна |
| Клик по цитате `[2]` с `anchor.kind === "message"` из выжимки соседнего треда | `megabrain-client` | Происходит переключение на исходный тред и прокрутка/фокус на целевое сообщение |

## Критерии приёмки

- 100% сценариев из `specs/space-context-ui/spec.md` покрыты автоматическими тестами.
- `pnpm i18n:keys --check` (0 отсутствующих/лишних ключей), `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm build` и `pnpm exec playwright test space-context-stage2` проходят с **0 ошибок**.
- В Electron E2E зафиксировано **0** нарушений CSP (`console.error` / `securitypolicyviolation`) и **0** модалок `[role="dialog"]` при просмотре изображений.
- Ни один новый пользовательский текст не содержит ML-жаргон (`вектор`, `чанк`, `RAG`, `эмбеддинг`, `VLM`, `OCR`).

## Данные и стенды

- **Изображения:** встроенный валидный PNG (`1x1` / `100x100` data URL) и минимальный валидный BMP-буфер для unit-тестов.
- **Блоки и цитаты:** фикстуры `ContextBlocksResponse` с 2 регионами (`bbox` в `[0, 1]`), фикстуры сканированного PDF (`anchor: { kind: "image", page: 2 }`), фикстуры `CitationRef` для `image` и `message`.
- **E2E-стенд:** Electron-сборка `megabrain-client` против локального `mock-gateway.ts` (без внешних сервисов).
