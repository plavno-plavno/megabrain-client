import type { NextConfig } from "next";

// Статический экспорт: в приложении нет сервера Next, данные renderer получает через preload (design, решение 10).
const config: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
};

export default config;
