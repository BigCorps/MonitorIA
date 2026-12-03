/** Public widget contract. Only these presentation values cross the boundary. */
export type SupportOptions = {
  product: "monitoria";
  variant: "standard" | "vip";
  mode: "floating" | "manual";
  color: "#58E2C7" | "#D4AF37"; // Compatibility with the currently published loader.
};
export type SupportEmbed = {
  mount(options: SupportOptions): boolean;
  open(): void;
  close(): void;
  destroy(): void;
};
export const SUPPORT_SCRIPT = "https://www.minhai.app/bigcorps-support-embed.js";
const SCRIPT_ID = "monitoria-bigcorps-support-script";

export function supportOptions(pathname: string, hostname: string, search = ""): SupportOptions | null {
  const marketing = pathname === "/" || pathname === "/vip/landing";
  const help = pathname === "/dashboard/support" || pathname === "/vip/dashboard/support";
  const onboarding = pathname === "/onboarding" || pathname.startsWith("/dashboard");
  const next = new URLSearchParams(search).get("next")?.split(/[?#]/, 1)[0];
  const protectLogin = pathname === "/login" && ["/protect/start", "/protect/central", "/dashboard/protect"].some(path => path === next);
  const protect = pathname === "/protect" || pathname.startsWith("/protect/") || protectLogin;
  if (!marketing && !help && !onboarding && !protect) return null;
  const vip = hostname.toLowerCase() === "vip.monitoria.cam" || pathname.startsWith("/vip/");
  return { product: "monitoria", variant: vip ? "vip" : "standard", mode: help ? "manual" : "floating", color: vip ? "#D4AF37" : "#58E2C7" };
}

function api(): SupportEmbed | undefined {
  const candidate = (window as Window & { BigCorpsSupportEmbed?: SupportEmbed }).BigCorpsSupportEmbed;
  return candidate && [candidate.mount, candidate.open, candidate.close, candidate.destroy].every(f => typeof f === "function") ? candidate : undefined;
}
let scriptLoad: Promise<SupportEmbed> | undefined;
/** One in-flight script, fetched on the first explicit support click. */
export function loadSupportEmbed(): Promise<SupportEmbed> {
  const ready = api();
  if (ready) return Promise.resolve(ready);
  if (scriptLoad) return scriptLoad;
  scriptLoad = new Promise<SupportEmbed>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SUPPORT_SCRIPT}"]`);
    const script = existing ?? document.createElement("script");
    const timeout = setTimeout(() => failed(), 10000);
    const cleanup = () => {
      clearTimeout(timeout);
      script.removeEventListener("load", loaded);
      script.removeEventListener("error", failed);
    };
    const loaded = () => {
      const embed = api();
      if (!embed) { failed(); return; }
      cleanup(); resolve(embed);
    };
    const failed = () => {
      cleanup();
      if (!existing) script.remove();
      reject(new Error("support_widget_unavailable"));
    };
    script.addEventListener("load", loaded, { once: true });
    script.addEventListener("error", failed, { once: true });
    if (!existing) {
      script.id = SCRIPT_ID;
      script.src = SUPPORT_SCRIPT;
      script.async = true;
      script.referrerPolicy = "strict-origin";
      document.head.appendChild(script);
    }
  }).catch(error => { scriptLoad = undefined; throw error; });
  return scriptLoad;
}

/** Reopening never remounts the iframe, preserving its conversation. */
export function createSupportSession(load: () => Promise<SupportEmbed> = loadSupportEmbed) {
  let active = true;
  let mounted: SupportEmbed | undefined;
  let pending: Promise<void> | undefined;
  return {
    open(options: SupportOptions): Promise<void> {
      if (!active) return Promise.resolve();
      if (mounted) { mounted.open(); return Promise.resolve(); }
      if (pending) return pending;
      pending = load().then(embed => {
        if (!active) return;
        if (!embed.mount(options)) throw new Error("support_widget_mount_failed");
        mounted = embed;
        embed.open();
      }).finally(() => { pending = undefined; });
      return pending;
    },
    dispose() {
      active = false;
      mounted?.destroy();
      mounted = undefined;
    },
  };
}
