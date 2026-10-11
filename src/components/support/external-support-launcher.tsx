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
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
      <span className={styles.srOnly}>Suporte MonitorIA</span>
    </a>
  );
}
