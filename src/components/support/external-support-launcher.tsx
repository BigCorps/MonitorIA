"use client";

import { usePathname } from "next/navigation";
import styles from "./external-support-launcher.module.css";

/**
 * Public marketing pages only. Private monitoring/camera pages keep their
 * existing Support navigation and never get another floating overlay.
 * Opening a first-party top-level support page avoids third-party cookie
 * blockers and does not forward organization, camera or user information.
 */
export function ExternalSupportLauncher() {
  const pathname = usePathname();
  if (pathname !== "/" && pathname !== "/vip/landing") return null;
  const isVip = pathname === "/vip/landing";
  return (
    <a
      className={`${styles.link} ${isVip ? styles.vip : styles.standard}`}
      href="https://www.minhai.app/monitoria/suporte"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Abrir suporte do MonitorIA em uma nova aba"
    >
      <span aria-hidden="true">◉</span>
      <span>Suporte MonitorIA</span>
    </a>
  );
}
