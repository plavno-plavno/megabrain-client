# Spec Delta: space-context-ui

## ADDED Requirements

### Requirement: Встроенный табличный просмотрщик `TablePreviewPane` в правой 60% сплит-панели
Клик по `.xlsx`, `.csv` или `.tsv` файлу (во вложениях, списке файлов Space, карточке контекста) или по цитате `anchor.kind === "table"` SHALL открывать `TablePreviewPane` внутри `FilePreviewPane` шириной `w-[60%]` с вкладками листов, табличной сеткой, подсветкой строк `rowStart..rowEnd` и фильтром — без модалок (`role="dialog"`, `fixed inset-0`), без inline `style="..."` и без ML-жаргона (концепт контекстов 11, 12; AGENTS.md).

#### Scenario: Клик по табличной цитате открывает нужный лист и подсвечивает строки в 60% панели
- **WHEN** пользователь кликает по цитате `[1]` (`filePath = "docs/price-q4.xlsx"`, `anchor = { kind: "table", sheet: "Q4", rowStart: 3, rowEnd: 4, col: "margin" }`) в треде Space
- **THEN** справа открывается `FilePreviewPane` шириной `w-[60%]` с `TablePreviewPane`, автоматически выбрана вкладка листа «Q4», строки 3–4 подсвечены (`data-row-highlighted="true"`), а чат слева остаётся видимым и интерактивным
- **AND** в DOM отсутствуют `[role="dialog"]`, `fixed inset-0` для превью и inline `style="..."`, а CSP фиксирует 0 нарушений

#### Scenario: Переключение листов, локальная фильтрация строк и превью расшаренного снимка таблицы
- **WHEN** пользователь переключает вкладку листа в `TablePreviewPane`, вводит текст в строку фильтра или открывает `.xlsx`/`.csv` из расшаренного снимка контекста
- **THEN** сетка мгновенно перерисовывается для выбранного листа и совпадений фильтра
- **AND** для расшаренного/снимкового файла клиент передаёт `sourceScope` и `versionId` в `space.readTable` → WS `context.table`

### Requirement: Безопасный IPC `space.readTable`, цитаты `table`/`db`, 9 языков и `docs/architecture.md`
Канал `space.readTable` SHALL валидироваться строго (`.strict()`, запрет `.derived/` и `..`) в `MAIN_INVOKE`, разбирать `.xlsx`/`.csv`/`.tsv` только в `main` или на сервере (`context.table`) с лимитом 10 МБ / 500 строк на лист без кэша на диск и быть отражён в `docs/architecture.md`. В `CitationList` цитаты `table` и `db` SHALL отображаться понятными карточками («Лист «Q4», стр. 3», «БД · orders») на 9 языках с RTL (концепт контекстов 11, 12).

#### Scenario: Отображение карточек цитат `table` и `db` без ошибок при клике по цитате БД
- **WHEN** сообщение ассистента содержит цитату таблицы `{ kind: "table", sheet: "Q4", rowStart: 14 }` и цитату БД `{ kind: "db", connectionId: "mcp:erp", table: "orders" }`
- **THEN** под сообщением отображаются карточки с иконками таблицы и базы данных («price-q4.xlsx · Лист «Q4», стр. 14» и «ERP · БД · orders») без ML-жаргона
- **AND** клик по цитате БД не вызывает `openSpaceFile` и не ломает UI, показывая безопасную сводку источника БД

#### Scenario: Проверка `MAIN_INVOKE`, `docs/architecture.md` и 9 словарей i18n
- **WHEN** запускаются `vitest src/shared/ipc.test.ts src/shared/architecture-doc.test.ts` и `pnpm i18n:keys --check`
- **THEN** канал `space.readTable` (метод `readSpaceTable`) присутствует в `docs/architecture.md`, отклоняет невалидные пути и лишние поля, а все 8 нерусских словарей имеют 100% покрытие ключей
