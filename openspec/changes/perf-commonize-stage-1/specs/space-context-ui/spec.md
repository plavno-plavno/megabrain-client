# Spec Delta

## ADDED Requirements

### Requirement: Выравнивание локальных схем departmentName, QuotaExceededDetail и NamedContextSummary
Локальные Zod-схемы `src/shared/context.ts` и `src/shared/quotas.ts` SHALL соответствовать `@megabrain/contracts`: допускать пустую строку в опциональном `departmentName` (`max(200)` без `min(1)`), требовать `remaining: z.literal(0)` в `QuotaExceededDetail` и корректно обрабатывать отсутствие опционального `expired` в `NamedContextSummary` через вычисление по `expiresAt` (концепт контекстов 11; аудит 2.1).

#### Scenario: Приём цитаты и карточки контекста с пустой строкой departmentName
- **WHEN** шлюз присылает `CitationRef`, `ActiveContextChip` или `NamedContextSummary` с `departmentName: ""`
- **THEN** клиентская валидация принимает полезную нагрузку без отбрасывания цитат и списка контекстов, а пустой бейдж отдела не рендерится в UI

#### Scenario: Строгое выравнивание поля remaining в QuotaExceededDetail
- **WHEN** поступает событие `quota.exceeded` или ответ `quotas.get` с `blockedBy` от сервера с `remaining: 0`
- **THEN** схема `QuotaExceededDetail` валидирует полезную нагрузку с `remaining: 0`, а ненулевое значение `remaining` отклоняется схемой как нарушение контракта

#### Scenario: Определение просроченности NamedContextSummary при отсутствии поля expired
- **WHEN** сервер присылает `NamedContextSummary` без поля `expired`, но с `expiresAt` в прошлом (в соответствии с `@megabrain/contracts`)
- **THEN** валидация списка контекстов проходит успешно, а UI вычисляет состояние «Устарело» по `expiresAt` и скрывает бейдж «Проверено»
