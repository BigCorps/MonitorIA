"use client";

import { useEffect, useState } from "react";
import styles from "./overview.module.css";

function remainingLabel(expiresAt: string, now: number) {
  const difference = Date.parse(expiresAt) - now;
  if (!Number.isFinite(difference)) return "Prazo indisponível";
  if (difference <= 0) return "Prazo encerrado";

  const totalMinutes = Math.ceil(difference / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}min`;
  return `${minutes}min`;
}

export function DashboardPeriodRemaining({
  expiresAt,
  renderedAt,
}: {
  expiresAt: string;
  renderedAt: string;
}) {
  // The same timestamp is used on the server and first client paint to
  // prevent hydration drift near minute/hour boundaries.
  const [now, setNow] = useState(() => Date.parse(renderedAt));

  useEffect(() => {
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  return (
    <strong className={styles.periodRemaining} aria-label="Tempo restante">
      {remainingLabel(expiresAt, now)}
    </strong>
  );
}
