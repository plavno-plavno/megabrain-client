/**
 * Проверка сигнатуры содержимого перед передачей файла (задача 9.5, второй шаг): расширение и первые байты
 * должны соответствовать; исполняемый файл под видом документа отклоняется.
 */
const EXECUTABLE: readonly Buffer[] = [
  Buffer.from("MZ"), // PE (Windows)
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]), // ELF
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), // Mach-O 64
  Buffer.from([0xce, 0xfa, 0xed, 0xfe]), // Mach-O 32
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]), // Mach-O fat / Java class
];
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const EXPECTED: Record<string, readonly Buffer[]> = {
  pdf: [Buffer.from("%PDF-")],
  docx: [ZIP],
  xlsx: [ZIP],
  pptx: [ZIP],
  zip: [ZIP],
  odt: [ZIP],
  ods: [ZIP],
  png: [Buffer.from([0x89, 0x50, 0x4e, 0x47])],
  jpg: [Buffer.from([0xff, 0xd8, 0xff])],
  jpeg: [Buffer.from([0xff, 0xd8, 0xff])],
  gif: [Buffer.from("GIF8")],
  doc: [Buffer.from([0xd0, 0xcf, 0x11, 0xe0])],
  xls: [Buffer.from([0xd0, 0xcf, 0x11, 0xe0])],
};
const TEXTUAL = new Set(["txt", "md", "csv", "tsv", "json", "xml", "html", "htm", "rtf", "log", "yaml", "yml"]);

export function signatureMatches(ext: string, head: Buffer): boolean {
  if (EXECUTABLE.some((m) => head.subarray(0, m.length).equals(m))) return false;
  const expected = EXPECTED[ext];
  if (expected) return expected.some((m) => head.subarray(0, m.length).equals(m));
  if (TEXTUAL.has(ext)) return !head.subarray(0, 8192).includes(0);
  return true; // прочие типы, разрешённые политикой: только запрет исполняемых сигнатур
}
