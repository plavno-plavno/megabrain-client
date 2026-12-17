# Proposal

## Why

На этапе 1 (`space-context-stage-1`) в `megabrain-client` появились безопасные цитатные чипы и якорное 60%-превью документов (PDF, DOCX, Markdown, код), однако растровые изображения из вложений и вкладки «Файлы» (`inbox/`, `docs/`) до сих пор открываются во внешней программе ОС (`files.open()`), а при переходе по цитате со скриншота или скана нет ни зума, ни SVG-подсветки области `bbox`, ни просмотра распознанного текста. Этап 2 (концепт контекстов, разделы 11 и 12) делает работу с изображениями, сканами PDF и цитатами из выжимок тредов полностью встроенной в 60%-сплит панели `FilePreviewPane` — строго без модалок, без ML-жаргона и с полным соблюдением CSP.

## What Changes

- **Встроенный просмотрщик изображений `ImagePreviewPane` в правой 60%-панели (`FilePreviewPane`, `w-[60%]`, без модалок):**
  - Дискретное масштабирование (`50%`, `75%`, `100%` / «По ширине», `125%`, `150%`, `200%`, `300%`) с кнопками `−` / сброс / `+` и горячими клавишами, реализованное строго статическими классами Tailwind без inline-атрибутов `style="..."` (100% совместимость с `style-src 'self'`).
  - SVG-оверлей подсветки нормализованного `bbox: [x1, y1, x2, y2]` (`<svg viewBox="0 0 1000 1000" preserveAspectRatio="none">`) поверх `<img>` при открытии по цитате с `anchor = { kind: "image", bbox, quote? }` или при выборе распознанного блока; валидация координат и автопрокрутка к выделенной области.
  - Опциональная сворачиваемая секция «Распознанный текст» (лениво загружаемая через существующий IPC `space.readBlocks`) с подсветкой цитаты `<mark>` и кликом по блоку для переключения выделенного `bbox` на картинке.
- **Открытие всех растровых изображений во встроенной 60%-панели:**
  - Хелпер `isImagePath` (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`) в `renderer/lib/utils.ts` и `src/shared/space-files.ts`, поддержка сигнатуры `BMP` в `src/main/space-actions.ts`.
  - Клик по изображению во вложениях чата (`Dialog`), в треде Space (`SpaceThreadView`) и в `SpaceFilesPage` открывает `FilePreviewPane` (`w-[60%]`) вместо `files.open()`, сохраняя кнопку «Открыть в системе».
- **Улучшения цитат и сканированных PDF:**
  - Человекочитаемое форматирование image-цитат в `CitationList` (иконка изображения, подпись «область» при наличии `bbox`, «стр. N» для скана PDF, либо «изображение» — без слов «VLM» и «OCR»).
  - Пометка «Распознано со скана» в `PdfPagesPreviewPane` для страниц, извлечённых со скана (`anchor.kind === "image"` с `page`).
  - Переход по цитате выжимки треда (`anchor = { kind: "message", threadId, messageId, seq }`) к исходному треду и фокусировка/подсветка целевого сообщения.
- **Локализация (9 языков + RTL) и тесты:**
  - Все новые строки в `keys.json` и 8 словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), логические RTL-классы.
  - Компонентные unit-тесты и Electron Playwright E2E (`test/e2e/space-context-stage2.e2e.ts`) с проверкой `w-[60%]`, `0` модалок `[role="dialog"]`, SVG `bbox`-оверлея, зума и `0` нарушений CSP.
- **Явно отложено на следующие этапы:**
  - **Этап 3:** `<ContextBar>` над композером, вкладка «Контексты» в `SpaceWorkspace`, модалка шаринга `live`/`snapshot` (`usePagePreviewOcclude`).
  - **Этап 4:** табличный просмотрщик XLSX/CSV (листы и строки) и отображение результатов `context.query@1`.
  - **Этап 5:** адаптивный чип Департамента, бейджи `Verified` и устаревания контекстов.
  - **Отложено (Post-MVP):** `AudioPreviewPane` и стриминг аудио с таймкодами.

## Capabilities

### New Capabilities

_(Новые отдельные capability не вводятся: Stage 2 расширяет существующую capability `space-context-ui`.)_

### Modified Capabilities

- `space-context-ui`: добавляются встроенный `ImagePreviewPane` в 60%-сплит панели с зумом, SVG-оверлеем `bbox` и сворачиваемым «Распознанным текстом» под строгой CSP, маршрутизация кликов по растровым изображениям в `FilePreviewPane`, форматирование цитат изображений/сканов без ML-жаргона, индикация сканированных страниц в `PdfPagesPreviewPane` и переход по цитатам выжимок тредов.

## Impact

- **`src/shared/space-files.ts`, `src/main/space-actions.ts`**: `isImagePath`, декодирование `image/bmp` по magic bytes в `readPreview`, расширение `OPENABLE` на `.bmp`. Новые IPC-каналы `MAIN_INVOKE` не добавляются (переиспользуются `space.readPreview` и `space.readBlocks`).
- **`renderer/lib/utils.ts`, `renderer/lib/markdown.tsx`**: `isImagePath`, форматирование `anchor.kind === "image"` и иконка изображения в `CitationList`.
- **`renderer/components/image-preview.tsx` (новый), `markdown-preview.tsx`, `pdf-pages-preview.tsx`, `space-files.tsx`, `space-thread.tsx`, `app.tsx`**: 60% сплит-просмотр изображений с зумом, SVG `bbox` и «Распознанным текстом»; бейдж «Распознано со скана» для страниц PDF; маршрутизация кликов по растровым изображениям.
- **Локализация и тесты**: `renderer/lib/i18n/{keys.json,*.json}`, `renderer/components/image-preview.test.tsx`, `renderer/lib/markdown-citations.test.tsx`, `renderer/components/space-context-ui.test.tsx`, `test/mocks/mock-gateway.ts`, `test/e2e/space-context-stage2.e2e.ts`.
