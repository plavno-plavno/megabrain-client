import { File, FileArchive, FileAudio, FileCode2, FileImage, FileJson, FileText, FileVideo, Globe } from "lucide-react";
import { cn } from "@/lib/utils";

// Prefer the actual filename. Some space uploads only have a generic MIME type.
const formats = [
  { ext: /^pdf$/, mime: /application\/pdf/, label: "PDF", color: "text-red-700 dark:text-red-400" },
  { ext: /^(docx?|wordx?|odt)$/, mime: /msword|wordprocessingml|opendocument\.text/, label: "DOC", color: "text-blue-700 dark:text-blue-400" },
  { ext: /^(xlsx?|ods)$/, mime: /excel|spreadsheet/, label: "XLS", color: "text-emerald-700 dark:text-emerald-400" },
  { ext: /^(pptx?|odp)$/, mime: /powerpoint|presentation/, label: "PPT", color: "text-orange-700 dark:text-orange-400" },
  { ext: /^(csv|tsv)$/, mime: /csv|tab-separated-values/, label: "CSV", color: "text-teal-700 dark:text-teal-400" },
  { ext: /^(md|markdown)$/, mime: /markdown/, label: "MD", color: "text-indigo-700 dark:text-indigo-400" },
  { ext: /^html?$/, mime: /html/, icon: Globe, color: "text-violet-700 dark:text-violet-400" },
  { ext: /^(png|jpe?g|gif|webp|svg|avif|bmp|tiff?)$/, mime: /^image\//, icon: FileImage, color: "text-fuchsia-700 dark:text-fuchsia-400" },
  { ext: /^jsonl?$/, mime: /json/, icon: FileJson, color: "text-amber-700 dark:text-amber-400" },
  { ext: /^(zip|gz|7z|tar|rar)$/, mime: /zip|compressed|archive/, icon: FileArchive, color: "text-amber-700 dark:text-amber-400" },
  { ext: /^(wav|mp3|ogg|m4a|flac)$/, mime: /^audio\//, icon: FileAudio, color: "text-sky-700 dark:text-sky-400" },
  { ext: /^(mp4|mov|webm|mkv)$/, mime: /^video\//, icon: FileVideo, color: "text-pink-700 dark:text-pink-400" },
  { ext: /^(xml|[cm]?js|jsx|tsx?|py|sh|css|scss|sql|ya?ml|toml)$/, mime: /xml|javascript|css|yaml/, icon: FileCode2, color: "text-indigo-700 dark:text-indigo-400" },
  { ext: /^(txt|log|rtf|ini|cfg|conf)$/, mime: /^text\//, icon: FileText, color: "text-muted-foreground" },
] as const;

export function FileIcon({ path, mediaType = "" }: { path: string; mediaType?: string }) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  const mime = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  const format = formats.find((f) => f.ext.test(ext)) ?? formats.find((f) => f.mime.test(mime));
  const Icon = format && "icon" in format ? format.icon : File;
  const label = format && "label" in format ? (format.ext.test(ext) && ext.length <= 4 ? ext.toUpperCase() : format.label) : null;
  return (
    <span aria-hidden="true" className={cn("row-thumb grid size-9 shrink-0 place-items-center", format?.color ?? "text-muted-foreground")}>
      {label ? (
        <svg className="size-9" viewBox="0 0 36 36" fill="currentColor">
          <path d="M9 2h12l9 9v20a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Z" fillOpacity=".12" stroke="currentColor" strokeWidth="1.7" />
          <path d="M21 2v7a2 2 0 0 0 2 2h7" fillOpacity=".25" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <rect y="15" width="29" height="14" rx="3" />
          <text x="14.5" y="25.5" textAnchor="middle" fontSize={label.length > 3 ? 8 : 10} fontWeight="800" className="fill-white dark:fill-black">
            {label}
          </text>
        </svg>
      ) : (
        <span className="grid size-9 place-items-center rounded-xl bg-current/10">
          <Icon className="size-5" />
        </span>
      )}
    </span>
  );
}
