# Design: space-context-stage-2 (megabrain-client)

## Context

См. `proposal.md` (Why). В `megabrain-client` уже работают:
- Правая встроенная панель `FilePreviewPane` (`renderer/components/markdown-preview.tsx`, `w-[60%]`, без `role="dialog"` и `fixed inset-0` согласно `AGENTS.md`).
- Строгий CSP в `src/main/csp.ts`: `style-src 'self'`, `img-src 'self' data:`, `script-src 'self' <hashes>`, `worker-src 'none'`, `frame-src 'none'`, `object-src 'none'`.
- IPC-каналы `space.readPreview` (возвращает `{ kind: "image", dataUrl }` для растровых изображений) и `space.readBlocks` (возвращает `ContextBlocksResponse` из `.derived/{path}.blocks.json`).
- `PdfPagesPreviewPane` (`renderer/components/pdf-pages-preview.tsx`), который уже умеет группировать блоки с `anchor.kind === "image" && anchor.page`.
- `CitationList` (`renderer/lib/markdown.tsx`) и `handleNavigateCitation` (`renderer/components/app.tsx`), который перенаправляет `anchor.kind === "message"` в `handleSearchSelect`.

## Goals / Non-Goals

**Goals:**
- Реализовать встроенный `ImagePreviewPane` внутри `FilePreviewPane` (`w-[60%]`) с зумом, SVG-подсветкой `bbox` и сворачиваемым «Распознанным текстом» при **нулевых** нарушениях строгой CSP `style-src 'self'`.
- Открывать все растровые изображения (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`) в `FilePreviewPane` (`w-[60%]`) вместо системного `files.open()`, сохраняя кнопку «Открыть в системе».
- Обеспечить человекочитаемые цитаты для изображений/сканов и надёжный переход к сообщению по цитате из выжимки треда, без ML-жаргона и с полной локализацией на 9 языков + RTL.

**Non-Goals:**
- Новые IPC-каналы в `MAIN_INVOKE` (существующих `space.readPreview` и `space.readBlocks` достаточно, `docs/architecture.md` сохраняет актуальность без изменений контракта).
- Модальные окна / лайтбоксы / всплывающие окна для просмотра изображений (строго запрещено `AGENTS.md`).
- Рисование/редактирование `bbox` пользователем или `<ContextBar>` (этап 3).

## Decisions

### 1. 100% CSP-безопасный зум и SVG `bbox`-оверлей без inline `style="..."`
- **Проблема:** `src/main/csp.ts` задаёт `style-src 'self'` без `'unsafe-inline'`. В Chromium это блокирует как `<style>`, так и React inline-атрибуты `style={{ width: ... }}` / `style={{ transform: ... }}`.
- **Решение:**
  - Масштаб реализован дискретным массивом шагов `ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 300]`, каждому из которых сопоставлен статический Tailwind-класс ширины (`w-[50%]`, `w-[75%]`, `w-full`, `w-[125%]`, `w-[150%]`, `w-[200%]`, `w-[300%]`), попадающий в внешний CSS-бандл `'self'`.
  - Контейнер изображения: `<div className={cn("relative inline-block shrink-0", ZOOM_WIDTH_CLASS[zoom])}>` внутри `overflow-auto` области прокрутки, внутри него `<img className="block h-auto w-full select-none" src={dataUrl} />` и поверх него `<svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1000 1000" preserveAspectRatio="none" data-testid="image-bbox-overlay">`.
  - Координаты `<rect>` задаются SVG-атрибутами `x={x1 * 1000}`, `y={y1 * 1000}`, `width={(x2 - x1) * 1000}`, `height={(y2 - y1) * 1000}` — геометрические SVG-атрибуты **не** подпадают под `style-src`, а `<img>` автоматически задаёт контейнеру точное соотношение сторон картинки, гарантируя попиксельное совпадение `bbox` на любом масштабе!
  - Стилизация `<rect>` выполняется Tailwind-классами (`fill-brand/15 stroke-brand`, `vectorEffect="non-scaling-stroke"`, `strokeWidth={2.5}`).
- **Альтернативы:**
  - *`<canvas>` для отрисовки изображения и `bbox`:* отклонено (лишняя сложность с HiDPI, перерисовкой и доступностью).
  - *Ослабление CSP до `'unsafe-inline'` в `style-src`:* категорически отклонено из соображений безопасности.

### 2. Санитизация `bbox` и ленивая загрузка «Распознанного текста»
- **Решение:**
  - Функция `normalizeBbox(raw)`: принимает `[x1, y1, x2, y2]`, проверяет конечность всех 4 чисел, диапазон `[0, 1]` и строгие неравенства `x2 - x1 >= 0.005` и `y2 - y1 >= 0.005`; при несоответствии возвращает `null` (подсветка просто не рендерится, просмотр не ломается).
  - `ImagePreviewPane` немедленно загружает `api()?.readSpacePreview?.(path, spaceId)` и параллельно best-effort запрашивает `api()?.readSpaceBlocks?.(path, spaceId)` — ошибка или отсутствие блоков никогда не блокируют и не скрывают само изображение.
  - Если блоки непустые, в верхней панели управления появляется кнопка «Распознанный текст» (с количеством фрагментов). По умолчанию секция свёрнута, если изображение открыто простым кликом, и может раскрываться пользователем; клик по блоку с `bbox` активирует его подсветку на изображении и прокручивает viewport к области.

### 3. Единая маршрутизация растровых изображений и поддержка BMP
- **Решение:**
  - Единый предикат `isImagePath(path)` (`/\.(png|jpe?g|webp|gif|bmp)$/i`) экспортируется из `src/shared/space-files.ts`, `renderer/lib/utils.ts` и `renderer/components/markdown-preview.tsx`.
  - В `src/main/space-actions.ts`: `detectRasterImageMime` дополняется проверкой сигнатуры BMP (`0x42 0x4d` → `image/bmp`), `readPreview` и `OPENABLE` включают `bmp`.
  - В `FilePreviewPane` (`markdown-preview.tsx`): при `isImagePath(path)` рендерится `ImagePreviewPane` (внутри `<aside data-testid="file-preview-pane" className="... w-[60%] ...">`).
  - В `app.tsx` (`Dialog`), `space-thread.tsx` (`SpaceThreadView`) и `space-files.tsx` (`SpaceFilesPage`): условие inline-открытия расширяется `|| isImagePath(path)`.

### 4. Навигация по цитатам и сканированные страницы PDF
- **Решение:**
  - В `renderer/lib/markdown.tsx`:
    - `formatCitationLocation`: для `anchor.kind === "image"` возвращает `t("стр. {page}", { page: anchor.page })` при наличии `page`, `t("область")` при наличии `bbox`, иначе `t("изображение")`.
    - `CitationList`: для `anchor.kind === "image"` отображает иконку `ImageIcon` из `lucide-react`.
  - В `PdfPagesPreviewPane` (`renderer/components/pdf-pages-preview.tsx`): для страницы, у которой все или часть блоков имеют `anchor.kind === "image"`, отображается компактный бейдж «Распознано со скана» (без «OCR»/«VLM»).
  - Для `anchor.kind === "message"`: `handleNavigateCitation` (`app.tsx`) уже маршрутизирует в целевой Space и тред через `handleSearchSelect` (`kind: "thread_message"`); проверяем и фиксируем тестами, что `SpaceThreadView` корректно прокручивает и подсвечивает целевое сообщение `focusTarget` после переключения треда.

### 5. Локализация (9 языков) и RTL
- **Решение:**
  - Все новые UI-строки («По ширине», «Увеличить», «Уменьшить», «Распознанный текст», «Распознано со скана», «область», «изображение», «Область на изображении» и т.д.) добавляются в `renderer/lib/i18n/keys.json` и переводятся во все 8 словарей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`).
  - В `ImagePreviewPane` используются логические CSS-классы (`border-s`, `text-start`, `ms-*`, `me-*`) для корректного RTL-рендера (`ar`/`ur`).

## Risks / Trade-offs

- **[Существующие тесты `space-files.test.tsx` могли проверять `openSpaceFile` при клике на `.png`]** → При реализации обновляем релевантные тесты на проверку встроенного `FilePreviewPane` (`w-[60%]`) с сохранением кнопки «Открыть в системе» (аналогично обновлению `.pdf`-тестов на этапе 1).
- **[Высокое разрешение картинки в `data:` URL]** → Уже ограничено `MAX_BINARY_PREVIEW = 10 МБ` в `src/main/space-actions.ts`; при превышении возвращается понятная ошибка `too_large` с предложением открыть в системе.
- **[Нестандартные соотношения сторон при зуме]** → Использование `w-[N%]` + `h-auto` на `<img>` и `absolute inset-0` на `<svg viewBox="0 0 1000 1000" preserveAspectRatio="none">` гарантирует сохранение пропорций и точное совпадение `bbox` при любой ориентации (портрет/альбом/панорама).

## Migration Plan

- Изменения обратно совместимы и не требуют миграции локального хранилища или изменений протокола IPC.
- Проверка `docs/architecture.md` через `vitest src/shared/architecture-doc.test.ts` остаётся зелёной, так как новые IPC-каналы не вводятся.
