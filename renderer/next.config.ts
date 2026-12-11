import type { NextConfig } from "next";

// Static export: the app has no Next server; the renderer receives data via preload (design, decision 10).
const config: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
};

export default config;
