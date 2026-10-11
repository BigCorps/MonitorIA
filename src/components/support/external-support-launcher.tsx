"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import Script from "next/script";

type SupportEmbed = {
  mount(options: { product: string; mode: string; color: string }): boolean;
  destroy(): void;
};
function api() {
  return (window as Window & { BigCorpsSupportEmbed?: SupportEmbed }).BigCorpsSupportEmbed;
}

/** Marketing: floating widget. Dashboard help: button-only widget.
 * No customer, session, camera or organization data is sent to BigCorps. */
export function ExternalSupportLauncher() {
  const pathname = usePathname();
  const isVip = pathname === "/vip/landing";
  const isMarketing = pathname === "/" || isVip;
  const isHelp = pathname === "/dashboard/support";
  const allowed = isMarketing || isHelp;
  const start = () => {
    if (!allowed) return;
    api()?.mount({
      product: "monitoria",
      mode: isHelp ? "manual" : "floating",
      color: isVip ? "#d4af37" : "#58e2c7",
    });
  };

  useEffect(() => {
    start();
    return () => api()?.destroy();
  }, [pathname]);

  if (!allowed) return null;
  return (
    <Script
      src="https://www.minhai.app/bigcorps-support-embed.js"
      strategy="afterInteractive"
      onReady={start}
    />
  );
}
