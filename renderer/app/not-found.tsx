"use client";

import { useT } from "@/lib/i18n";

export default function NotFound() {
  const t = useT();
  return <main className="flex h-full items-center justify-center text-muted-foreground">{t("Страница не найдена")}</main>;
}
