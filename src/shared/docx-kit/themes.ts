export type DocThemeId = "corporate" | "minimal" | "legal";

export interface DocThemeTokens {
  readonly id: DocThemeId;
  readonly bodyFont: string;
  readonly headingFont: string;
  readonly codeFont: string;
  readonly bodySizeHalfPt: number;
  readonly textColor: string;
  readonly mutedColor: string;
  readonly accentColor: string;
  readonly tableHeaderFill: string;
  readonly tableHeaderText: string;
  readonly tableBorderColor: string;
  readonly codeFill: string;
  readonly calloutStyles: Readonly<Record<"info" | "warning" | "success" | "note", { border: string; fill: string; title: string }>>;
}

export const DOC_THEMES: Readonly<Record<DocThemeId, DocThemeTokens>> = {
  corporate: {
    id: "corporate",
    bodyFont: "Calibri",
    headingFont: "Calibri",
    codeFont: "Consolas",
    bodySizeHalfPt: 22, // 11pt
    textColor: "1F2937",
    mutedColor: "6B7280",
    accentColor: "2B4C7E",
    tableHeaderFill: "2B4C7E",
    tableHeaderText: "FFFFFF",
    tableBorderColor: "CBD5E1",
    codeFill: "F3F4F6",
    calloutStyles: {
      info: { border: "2563EB", fill: "EFF6FF", title: "1E40AF" },
      warning: { border: "D97706", fill: "FFFBEB", title: "92400E" },
      success: { border: "059669", fill: "ECFDF5", title: "065F46" },
      note: { border: "6B7280", fill: "F8FAFC", title: "334155" },
    },
  },
  minimal: {
    id: "minimal",
    bodyFont: "Segoe UI",
    headingFont: "Segoe UI",
    codeFont: "Consolas",
    bodySizeHalfPt: 21, // 10.5pt
    textColor: "111827",
    mutedColor: "6B7280",
    accentColor: "111827",
    tableHeaderFill: "F3F4F6",
    tableHeaderText: "111827",
    tableBorderColor: "E5E7EB",
    codeFill: "F9FAFB",
    calloutStyles: {
      info: { border: "3B82F6", fill: "F8FAFC", title: "1D4ED8" },
      warning: { border: "F59E0B", fill: "FFFBEB", title: "92400E" },
      success: { border: "10B981", fill: "F0FDF4", title: "047857" },
      note: { border: "9CA3AF", fill: "F9FAFB", title: "374151" },
    },
  },
  legal: {
    id: "legal",
    bodyFont: "Times New Roman",
    headingFont: "Georgia",
    codeFont: "Courier New",
    bodySizeHalfPt: 24, // 12pt
    textColor: "111111",
    mutedColor: "4B5563",
    accentColor: "1E3A5F",
    tableHeaderFill: "E5E7EB",
    tableHeaderText: "111111",
    tableBorderColor: "9CA3AF",
    codeFill: "F3F4F6",
    calloutStyles: {
      info: { border: "1E3A5F", fill: "F1F5F9", title: "1E3A5F" },
      warning: { border: "92400E", fill: "FEF3C7", title: "78350F" },
      success: { border: "166534", fill: "DCFCE7", title: "14532D" },
      note: { border: "4B5563", fill: "F3F4F6", title: "1F2937" },
    },
  },
};
