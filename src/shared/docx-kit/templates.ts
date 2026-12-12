import type { DocBlueprint, DocTemplateId } from "./schema";

type Translate = (key: string) => string;

/** Builds a valid starter `DocBlueprint` v1 for the chosen template. */
export function createBlueprintFromTemplate(
  template: DocTemplateId = "blank",
  title?: string,
  tr: Translate = (s) => s,
): DocBlueprint {
  const cleanTitle = title?.trim() || undefined;
  switch (template) {
    case "memo":
      return {
        version: 1,
        meta: { title: cleanTitle ?? tr("Служебная записка") },
        page: { size: "A4", orientation: "portrait", margins: "normal" },
        headerFooter: {
          headerText: cleanTitle ?? tr("Служебная записка"),
          footerText: "{page} / {pages}",
          showPageNumbers: true,
        },
        theme: "corporate",
        blocks: [
          { id: "b_1", type: "heading", level: 1, runs: [{ text: cleanTitle ?? tr("Служебная записка") }] },
          {
            id: "b_2",
            type: "callout",
            tone: "info",
            title: tr("Краткое резюме"),
            runs: [{ text: tr("Основной вывод и предлагаемое решение.") }],
          },
          { id: "b_3", type: "heading", level: 2, runs: [{ text: tr("Контекст") }] },
          { id: "b_4", type: "paragraph", runs: [{ text: tr("Опишите предпосылки и ключевые факты.") }] },
          { id: "b_5", type: "heading", level: 2, runs: [{ text: tr("Следующие шаги") }] },
          {
            id: "b_6",
            type: "taskList",
            items: [{ checked: false, runs: [{ text: tr("Согласовать план действий") }] }],
          },
        ],
      };
    case "report":
      return {
        version: 1,
        meta: { title: cleanTitle ?? tr("Аналитический отчёт") },
        page: { size: "A4", orientation: "portrait", margins: "normal" },
        headerFooter: {
          headerText: cleanTitle ?? tr("Аналитический отчёт"),
          footerText: "{page} / {pages}",
          showPageNumbers: true,
        },
        theme: "corporate",
        blocks: [
          { id: "b_1", type: "heading", level: 1, runs: [{ text: cleanTitle ?? tr("Аналитический отчёт") }] },
          { id: "b_2", type: "toc", title: tr("Оглавление"), maxLevel: 3 },
          { id: "b_3", type: "heading", level: 2, runs: [{ text: tr("Ключевые показатели") }] },
          {
            id: "b_4",
            type: "table",
            headerRow: true,
            columns: [{ widthPct: 40 }, { widthPct: 30 }, { widthPct: 30 }],
            rows: [
              {
                cells: [
                  { runs: [{ text: tr("Показатель"), bold: true }] },
                  { runs: [{ text: tr("Текущий период"), bold: true }] },
                  { runs: [{ text: tr("Динамика"), bold: true }] },
                ],
              },
              {
                cells: [{ runs: [{ text: "—" }] }, { runs: [{ text: "—" }] }, { runs: [{ text: "—" }] }],
              },
            ],
          },
          { id: "b_5", type: "heading", level: 2, runs: [{ text: tr("Выводы и рекомендации") }] },
          { id: "b_6", type: "paragraph", runs: [{ text: tr("Сформулируйте выводы по результатам анализа.") }] },
        ],
      };
    case "meeting_notes":
      return {
        version: 1,
        meta: { title: cleanTitle ?? tr("Протокол встречи") },
        page: { size: "A4", orientation: "portrait", margins: "normal" },
        headerFooter: {
          headerText: cleanTitle ?? tr("Протокол встречи"),
          footerText: "{page} / {pages}",
          showPageNumbers: true,
        },
        theme: "minimal",
        blocks: [
          { id: "b_1", type: "heading", level: 1, runs: [{ text: cleanTitle ?? tr("Протокол встречи") }] },
          { id: "b_2", type: "heading", level: 2, runs: [{ text: tr("Повестка") }] },
          {
            id: "b_3",
            type: "bulletList",
            items: [{ runs: [{ text: tr("Вопрос 1") }] }],
          },
          { id: "b_4", type: "heading", level: 2, runs: [{ text: tr("Решения и задачи") }] },
          {
            id: "b_5",
            type: "taskList",
            items: [{ checked: false, runs: [{ text: tr("Зафиксировать ответственных и сроки") }] }],
          },
        ],
      };
    case "blank":
    default:
      return {
        version: 1,
        meta: cleanTitle ? { title: cleanTitle } : {},
        page: { size: "A4", orientation: "portrait", margins: "normal" },
        headerFooter: {},
        theme: "corporate",
        blocks: cleanTitle
          ? [
              { id: "b_1", type: "heading", level: 1, runs: [{ text: cleanTitle }] },
              { id: "b_2", type: "paragraph", runs: [{ text: "" }] },
            ]
          : [{ id: "b_1", type: "paragraph", runs: [{ text: "" }] }],
      };
  }
}
