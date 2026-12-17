import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingIncludes: {
    "/api/cron/pdv-monitoring": ["./runtime-assets/pdv/ffmpeg.gz"],
    "/api/cron/pdv-sale-gallery": ["./runtime-assets/pdv/ffmpeg.gz"],
    "/api/pdv/local-inference": ["./runtime-assets/pdv/ffmpeg.gz"],
    "/api/cron/pdv-luna-overdue": ["./runtime-assets/pdv/ffmpeg.gz"],
  },
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/onesignal/OneSignalSDKWorker.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, max-age=0, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/onesignal/" },
        ],
      },
      {
        source: "/.well-known/assetlinks.json",
        headers: [
          { key: "Content-Type", value: "application/json; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
        ],
      },
      {
        source: "/dashboard/support/documentos-vmpay/:document",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};

export default nextConfig;
