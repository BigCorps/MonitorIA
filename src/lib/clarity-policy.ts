/** Only the three public marketing landings may start a Clarity recorder. */
export function clarityLandingAllowed(hostname: string, pathname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "vip.monitoria.cam") return pathname === "/" || pathname === "/vip/landing";
  return (host === "monitoria.cam" || host === "www.monitoria.cam") &&
    (pathname === "/" || pathname === "/protect" || pathname === "/protect/");
}
