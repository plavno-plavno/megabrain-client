import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppI18n } from "@/lib/i18n";
import "./globals.css";

export const metadata: Metadata = { title: "megabrain" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru" className="dark">
      <body className="h-screen overflow-hidden">
        <AppI18n>{children}</AppI18n>
      </body>
    </html>
  );
}
