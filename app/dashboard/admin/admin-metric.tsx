import type { ReactNode } from "react";
import styles from "./admin.module.css";

export function AdminMetric({
  title,
  value,
  subtitle,
  emphasized = false,
}: {
  title: string;
  value: ReactNode;
  subtitle?: string;
  emphasized?: boolean;
}) {
  return (
    <article
      className={`${styles.metricCard} ${
        emphasized ? styles.metricCardEmphasized : ""
      }`}
    >
      <span>{title}</span>
      <strong>{value}</strong>
      {subtitle ? <small>{subtitle}</small> : null}
    </article>
  );
}
