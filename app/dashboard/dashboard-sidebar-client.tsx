"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import styles from "./dashboard-sidebar.module.css";

export type DashboardSection =
  | "overview"
  | "protect"
  | "cameras"
  | "recordings"
  | "events"
  | "sessions"
  | "routines"
  | "processes"
  | "operational-profiles"
  | "camera-health"
  | "avisos"
  | "reports"
  | "referrals"
  | "integrations"
  | "search"
  | "trial"
  | "plans"
  | "billing"
  | "storage"
  | "installer"
  | "profile"
  | "activity"
  | "intelligence"
  | "administration"
  | "admin";

type NavId =
  | "protect"
  | "overview"
  | "monitoring"
  | "cameras"
  | "avisos"
  | "reports"
  | "referrals"
  | "integrations"
  | "search"
  | "settings"
  | "admin";

type Props = {
  organizationName: string;
  userEmail: string | null;
  active: DashboardSection;
  organizationRole: string;
  isInternalOperator: boolean;
  referralsEnabled?: boolean;
  separateReports?: boolean;
  variant?: "standard" | "vip";
  preview?: boolean;
  protectLink?: { href: string; label: string } | null;
};

type NavigationItem = {
  id: NavId;
  href: string;
  label: string;
  icon: ReactNode;
  adminStar?: boolean;
  disabled?: boolean;
};

function Icon({ children }: { children?: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {children}
    </svg>
  );
}

function SettingsIcon() {
  return (
    <Icon>
      <circle cx="12" cy="8" r="3" />
      <path d="M5 21c0-4 2.8-7 7-7s7 3 7 7" />
      <path d="M19 4v5M16.5 6.5h5" />
    </Icon>
  );
}

const baseItems: NavigationItem[] = [
  {
    id: "overview",
    href: "/dashboard",
    label: "Visão geral",
    icon: (
      <Icon>
        <path d="M3.5 10.5 12 3l8.5 7.5" />
        <path d="M5.5 9.5V21h13V9.5" />
      </Icon>
    ),
  },
  {
    id: "monitoring",
    href: "/dashboard/events",
    label: "Monitoramento",
    icon: (
      <Icon>
        <path d="M4 6h16M4 12h16M4 18h16" />
        <circle cx="7" cy="6" r="1" />
        <circle cx="14" cy="12" r="1" />
      </Icon>
    ),
  },
  {
    id: "cameras",
    href: "/dashboard/cameras",
    label: "Câmeras",
    icon: (
      <Icon>
        <rect x="3" y="6" width="18" height="13" rx="3" />
        <circle cx="12" cy="12.5" r="3.5" />
      </Icon>
    ),
  },
  {
    id: "avisos",
    href: "/dashboard/avisos",
    label: "Avisos",
    icon: <Icon><path d="M6 16V10a6 6 0 0 1 12 0v6l2 2H4l2-2Z" /><path d="M10 21h4" /></Icon>,
  },
  {
    id: "reports",
    href: "/dashboard/relatorios",
    label: "Relatórios",
    icon: <Icon><path d="M5 3h14v18H5zM8 8h8M8 13h8M8 18h5" /></Icon>,
  },
  {
    id: "referrals",
    href: "/dashboard/indicacao",
    label: "Indicação",
    icon: <Icon><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0M19 8v6m-3-3h6" /></Icon>,
  },
  {
    id: "integrations",
    href: "/dashboard/integrations",
    label: "Integrações",
    icon: (
      <Icon>
        <path d="M9 7H7a4 4 0 0 0 0 8h2" />
        <path d="M15 7h2a4 4 0 0 1 0 8h-2" />
        <path d="M8.5 12h7" />
      </Icon>
    ),
  },
  {
    id: "search",
    href: "/dashboard/search",
    label: "Pesquisa IA",
    icon: (
      <Icon>
        <rect x="4" y="6" width="16" height="13" rx="4" />
        <path d="M12 3v3M8 11h.01M16 11h.01M8 15h8" />
      </Icon>
    ),
  },
];

const adminItem: NavigationItem = {
  id: "admin",
  href: "/dashboard/admin",
  label: "Painel Admin",
  adminStar: true,
  icon: (
    <Icon>
      <path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z" />
    </Icon>
  ),
};

function resolvedActive(pathname: string, fallback: DashboardSection): NavId {
  if (pathname === "/dashboard" || pathname.startsWith("/vip/dashboard")) return "overview";

  if (
    pathname.startsWith("/dashboard/admin") ||
    pathname.startsWith("/dashboard/operations/ai") ||
    pathname.startsWith("/dashboard/vision-tests")
  ) {
    return "admin";
  }

  if (
    pathname.startsWith("/dashboard/cameras") ||
    pathname.startsWith("/dashboard/installer")
  ) {
    return "cameras";
  }

  // O teste de arquivos continua acessível pela jornada de onboarding.
  if (pathname.startsWith("/dashboard/recordings")) {
    return "cameras";
  }

  if (
    pathname.startsWith("/dashboard/activity") ||
    pathname.startsWith("/dashboard/events") ||
    pathname.startsWith("/dashboard/sessions") ||
    pathname.startsWith("/dashboard/intelligence") ||
    pathname.startsWith("/dashboard/routines") ||
    pathname.startsWith("/dashboard/processes") ||
    pathname.startsWith("/dashboard/operational-profiles") ||
    pathname.startsWith("/dashboard/camera-health") ||
    pathname === "/dashboard/operations"
  ) {
    return "monitoring";
  }

  if (pathname.startsWith("/dashboard/protect")) return "protect";
  if (pathname.startsWith("/dashboard/relatorios") || pathname.startsWith("/dashboard/avisos/relatorios")) return "reports";
  if (pathname.startsWith("/dashboard/indicacao")) return "referrals";
  if (pathname.startsWith("/dashboard/avisos")) return "avisos";

  if (pathname.startsWith("/dashboard/integrations")) {
    return "integrations";
  }

  if (pathname.startsWith("/dashboard/search")) {
    return "search";
  }

  if (
    pathname.startsWith("/dashboard/administration") ||
    pathname.startsWith("/dashboard/trial") ||
    pathname.startsWith("/dashboard/plans") ||
    pathname.startsWith("/dashboard/billing") ||
    pathname.startsWith("/dashboard/storage") ||
    pathname.startsWith("/dashboard/profile") ||
    pathname.startsWith("/dashboard/assistant-credits") ||
    pathname.startsWith("/dashboard/support")
  ) {
    return "settings";
  }

  const map: Record<DashboardSection, NavId> = {
    overview: "overview",
    protect: "protect",
    cameras: "cameras",
    recordings: "cameras",
    installer: "cameras",
    events: "monitoring",
    sessions: "monitoring",
    routines: "monitoring",
    processes: "monitoring",
    "operational-profiles": "monitoring",
    "camera-health": "monitoring",
    activity: "monitoring",
    intelligence: "monitoring",
    avisos: "avisos",
    reports: "reports",
    referrals: "referrals",
    integrations: "integrations",
    search: "search",
    trial: "settings",
    plans: "settings",
    billing: "settings",
    storage: "settings",
    profile: "settings",
    administration: "settings",
    admin: "admin",
  };

  return map[fallback];
}

function Brand({ variant = "standard", preview = false }: { variant?: "standard" | "vip"; preview?: boolean }) {
  return (
    <Link
      href={variant === "vip" && preview ? "/vip/dashboard" : "/dashboard"}
      className={`dashboard-brand ${styles.brand}`}
      aria-label="Abrir visão geral da MonitorIA"
    >
      <span
        className={`dashboard-logo-mark ${styles.logoMark}`}
        aria-hidden="true"
      >
        <img src={variant === "vip" ? "/vip-favicon.svg" : "/favicon.svg"} alt="" width={24} height={24} />
      </span>
      <span className={styles.brandText}>
        Monitor<span>IA</span>{variant === "vip" ? <b className={styles.vipBadge}>VIP</b> : ".cam"}
      </span>
    </Link>
  );
}

function MenuIcon({ open }: { open: boolean }) {
  return (
    <Icon>
      {open ? (
        <>
          <path d="m6 6 12 12" />
          <path d="M18 6 6 18" />
        </>
      ) : (
        <>
          <path d="M4 7h16" />
          <path d="M4 12h16" />
          <path d="M4 17h16" />
        </>
      )}
    </Icon>
  );
}

function Navigation({
  items,
  current,
  onNavigate,
}: {
  items: NavigationItem[];
  current: NavId;
  onNavigate?: () => void;
}) {
  return (
    <nav className={styles.navigation} aria-label="Menu do dashboard">
      {items.map((item) => item.disabled ? (
        <span key={item.id} className={styles.disabledLink} aria-disabled="true" title="Disponível após a ativação do VIP">
          <span className={styles.navIcon}>{item.icon}</span>
          <span className={styles.navLabel}>{item.label}</span>
        </span>
      ) : (
        <Link
          className={
            current === item.id ? `active ${styles.activeLink}` : undefined
          }
          href={item.href}
          key={item.id}
          onClick={onNavigate}
          aria-current={current === item.id ? "page" : undefined}
        >
          <span className={styles.navIcon}>{item.icon}</span>
          <span className={styles.navLabel}>
            {item.label}
            {item.adminStar ? (
              <span className={styles.adminStar} aria-label="acesso interno">
                ★
              </span>
            ) : null}
          </span>
          <span className={styles.navArrow} aria-hidden="true">
            ›
          </span>
        </Link>
      ))}
    </nav>
  );
}

function Account({
  organizationName,
  userEmail,
  settingsActive,
  preview = false,
  protectLink,
}: {
  organizationName: string;
  userEmail: string | null;
  settingsActive: boolean;
  preview?: boolean;
  protectLink?: Props["protectLink"];
}) {
  const initial = organizationName.trim().charAt(0).toUpperCase() || "M";

  return (
    <div className={`sidebar-account ${styles.account}`}>
      {protectLink && !protectLink.href.startsWith("/dashboard/protect") && <Link className={styles.accountSettings} href={protectLink.href}>
        <span>{protectLink.label}</span>
      </Link>}
      {preview ? <div className={styles.accountIdentity}>
        <span className={styles.accountAvatar} aria-hidden="true">{initial}</span>
        <div><span>{organizationName}</span><small>{userEmail ?? "Usuário autenticado"}</small></div>
      </div> : <Link
        className={styles.accountIdentity}
        href="/dashboard/profile"
        aria-label="Abrir perfil e dados da empresa"
      >
        <span className={styles.accountAvatar} aria-hidden="true">
          {initial}
        </span>
        <div>
          <span>{organizationName}</span>
          <small>{userEmail ?? "Usuário autenticado"}</small>
        </div>
      </Link>}
      {!preview ? <Link
        className={`${styles.accountSettings} ${
          settingsActive ? styles.accountSettingsActive : ""
        }`}
        href="/dashboard/profile"
        aria-current={settingsActive ? "page" : undefined}
      >
        <span className={styles.accountSettingsIcon} aria-hidden="true">
          <SettingsIcon />
        </span>
        <span>Configurações</span>
      </Link> : null}
      <form action="/auth/signout" method="post">
        <button type="submit">Sair da conta</button>
      </form>
    </div>
  );
}

export function DashboardSidebarClient({
  organizationName,
  userEmail,
  active,
  isInternalOperator,
  referralsEnabled = false,
  separateReports = false,
  variant = "standard",
  preview = false,
  protectLink,
}: Props) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  const resolved = resolvedActive(pathname, active);
  const current = resolved === "reports" && !separateReports ? "avisos" : resolved;

  const items = useMemo(
    () => [...baseItems.filter((item) => (item.id !== "referrals" || referralsEnabled) && (item.id !== "reports" || separateReports)), ...(protectLink?.href.startsWith("/dashboard/protect") ? [{ id: "protect" as const, href: protectLink.href, label: "Protect", icon: <Icon><path d="M12 3l8 3v6c0 5-4 8-8 10-4-2-8-5-8-10V6l8-3Z"/><path d="m8 12 3 3 5-6"/></Icon> }] : []), ...(isInternalOperator && !preview ? [adminItem] : [])],
    [isInternalOperator, preview, protectLink, referralsEnabled, separateReports],
  );

  const navigationItems = items.map((item) => ({
    ...item,
    href: variant === "vip" && preview && item.id === "overview" ? "/vip/dashboard" : item.href,
    disabled: preview && item.id !== "overview",
  }));

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;

    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    window.addEventListener("keydown", close);

    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <>
      <aside className={`dashboard-sidebar ${styles.sidebar}`}>
        <div className={styles.desktopBrand}>
          <Brand variant={variant} preview={preview} />
        </div>
        <div className={styles.desktopNavigation}>
          <Navigation items={navigationItems} current={current} />
        </div>
        <div className={styles.desktopAccount}>
          <Account
            organizationName={organizationName}
            userEmail={userEmail}
            settingsActive={current === "settings"}
            preview={preview}
            protectLink={protectLink}
          />
        </div>

        <div className={styles.mobileBar}>
          <Brand variant={variant} preview={preview} />
          <button
            type="button"
            className={styles.menuButton}
            data-variant={variant}
            aria-label={
              open ? "Fechar menu do dashboard" : "Abrir menu do dashboard"
            }
            aria-controls={drawerId}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <MenuIcon open={open} />
          </button>
        </div>
      </aside>

      <div
        className={`${styles.mobileOverlay} ${
          open ? styles.overlayVisible : ""
        }`}
        aria-hidden={!open}
        onClick={() => setOpen(false)}
      />

      <aside
        id={drawerId}
        className={`${styles.mobileDrawer} ${open ? styles.drawerOpen : ""}`}
        aria-hidden={!open}
        aria-label="Navegação mobile da MonitorIA"
      >
        <div className={styles.drawerHeader}>
          <div>
            <span>MENU PRINCIPAL</span>
            <strong>{organizationName}</strong>
          </div>
          <button
            type="button"
            aria-label="Fechar menu"
            data-variant={variant}
            onClick={() => setOpen(false)}
          >
            <MenuIcon open />
          </button>
        </div>

        <Navigation
          items={navigationItems}
          current={current}
          onNavigate={() => setOpen(false)}
        />

        <Account
          organizationName={organizationName}
          userEmail={userEmail}
          settingsActive={current === "settings"}
            preview={preview}
          protectLink={protectLink}
        />
      </aside>
    </>
  );
}
