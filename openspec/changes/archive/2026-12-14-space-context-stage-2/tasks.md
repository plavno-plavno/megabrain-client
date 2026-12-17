# Tasks: space-context-stage-2 (megabrain-client)

## 1. Поддержка изображений в main/shared и компонент `ImagePreviewPane`

- [x] 1.1 Добавить `isImagePath` в `src/shared/space-files.ts` и `renderer/lib/utils.ts`, расширить `src/main/space-actions.ts` поддержкой BMP (`0x42 0x4d` → `image/bmp`) в `detectRasterImageMime`, `readPreview` и `OPENABLE`; добавить unit-тесты в `src/main/space-actions.test.ts` (проверка: `pnpm test -- src/main/space-actions.test.ts`).
- [x] 1.2 Реализовать `renderer/components/image-preview.tsx` (`ImagePreviewPane`): дискретный зум (`50%`, `75%`, `100%` / «По ширине», `125%`, `150%`, `200%`, `300%`) строго статическими классами Tailwind без inline `style="..."`, SVG-оверлей `bbox` (`<svg viewBox="0 0 1000 1000" preserveAspectRatio="none">`) с санитизацией координат, сворачиваемая секция «Распознанный текст» (лениво через `space.readBlocks`, подсветка цитаты `<mark>`, выбор `bbox` кликом по блоку, ноль ML-жаргона) и логические RTL-классы; покрыть компонентными тестами `renderer/components/image-preview.test.tsx` (проверка: `pnpm test -- renderer/components/image-preview.test.tsx`).

## 2. Интеграция в 60% сплит-панель, цитаты и сканированные страницы PDF

- [x] 2.1 Подключить `ImagePreviewPane` в `FilePreviewPane` (`renderer/components/markdown-preview.tsx`, строго `w-[60%]`, без `role="dialog"` и `fixed inset-0`) и перенаправить клики по растровым изображениям в `renderer/components/{app.tsx,space-thread.tsx,space-files.tsx}` во встроенную 60%-панель с сохранением кнопки «Открыть в системе»; обновить и дополнить тесты `space-files.test.tsx` и `space-context-ui.test.tsx` (проверка: `pnpm test -- renderer/components/space-files.test.tsx renderer/components/space-context-ui.test.tsx`).
- [x] 2.2 Обновить `renderer/lib/markdown.tsx` (`formatCitationLocation` и `CitationList` — иконка изображения, локации «область» / «стр. N» / «изображение» без ML-жаргона), добавить бейдж «Распознано со скана» в `renderer/components/pdf-pages-preview.tsx` для блоков с `anchor.kind === "image"` и проверить фокусировку целевого сообщения при переходе по цитате выжимки треда (`anchor.kind === "message"`); покрыть тестами `markdown-citations.test.tsx`, `pdf-pages-preview.test.tsx` и `space-context-ui.test.tsx` (проверка: `pnpm test -- renderer/lib/markdown-citations.test.tsx renderer/components/pdf-pages-preview.test.tsx renderer/components/space-context-ui.test.tsx`).

## 3. Локализация (9 языков + RTL) и сквозная верификация Electron E2E

- [x] 3.1 Добавить все новые строки в `renderer/lib/i18n/keys.json` и перевести во всех 8 словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), убедившись в отсутствии ML-жаргона (проверка: `pnpm i18n:keys --check`).
- [x] 3.2 Расширить `test/mocks/mock-gateway.ts` (фикстура PNG, `context.blocks` с `bbox`, цитаты `image` и `message` выжимки треда) и добавить Electron Playwright E2E `test/e2e/space-context-stage2.e2e.ts` с проверкой `w-[60%]`, `0` `[role="dialog"]`, SVG `bbox`-оверлея, зума, «Распознанного текста», клика по PNG в Space Files, перехода по message-цитате и `0` ошибок CSP (проверка: `pnpm build && pnpm exec playwright test space-context-stage2`).
- [x] 3.3 Выполнить полную проверку качества клиента: `pnpm i18n:keys --check && pnpm typecheck && pnpm lint && pnpm test && pnpm test:int && pnpm build`.
