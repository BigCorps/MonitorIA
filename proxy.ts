import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/src/lib/supabase/proxy";
import { helpPath, helpTutorials } from "@/src/lib/help/tutorials";
import { appConfig } from "@/src/lib/app-config";
import { vipConfig } from "@/src/vip/config";

const protectPilotHost = "monitoria-protect-casa-verde.vercel.app";

export async function proxy(request: NextRequest) {
  const hostname = request.nextUrl.hostname.toLowerCase();
  const pathname = request.nextUrl.pathname;
  if (hostname === protectPilotHost) {
    const pair = pathname === "/api/protect/pilot/pair" && ["GET", "POST"].includes(request.method);
    const push = pathname === "/api/protect/pilot/push" && request.method === "POST";
    if (process.env.VERCEL_ENV === "preview" && (pair || push)) return NextResponse.next();
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  // Dedicated signed synthetic probes; no customer session.
  if (pathname === "/api/internal/phase2d-synthetic" || pathname === "/api/internal/phase2d-s3-synthetic" || pathname === "/api/internal/phase2d-s3-conditional") {
    return hostname === appConfig.domain && request.method === "POST" && !request.nextUrl.search
      ? NextResponse.next()
      : new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  // Separately signed PDV workers. Each handler independently validates\n  // production, exact path, worker key, request freshness and scope.
  if (pathname === "/api/internal/pdv/phase2d-shadow" || pathname === "/api/internal/pdv/phase2d-gallery") {
    return hostname === appConfig.domain && request.nextUrl.protocol === "https:" && request.method === "POST" && !request.nextUrl.search
      ? NextResponse.next()
      : new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  if (/^\/(?:_next\/(?:static|image)|favicon\.ico|manifest\.webmanifest|\.well-known\/assetlinks\.json)/.test(pathname) ||
      /\.(?:svg|png|jpg|jpeg|gif|webp|ico)$/.test(pathname)) return NextResponse.next();

  const isMain = hostname === appConfig.domain;
  const isVip = hostname === vipConfig.domain;
  const isPreview = hostname.endsWith(".vercel.app");
  if (process.env.VERCEL_ENV === "production" &&
      ((pathname.startsWith("/api/protect/installation/") && !isMain) ||
       ((pathname === "/protect" || pathname.startsWith("/protect/")) && !isMain && !isVip))) {
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const isLocal =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".local");

  if (
    process.env.VERCEL_ENV === "production" &&
    !isMain &&
    !isVip &&
    !isPreview &&
    !isLocal
  ) {
    const canonical = request.nextUrl.clone();
    canonical.protocol = "https:";
    canonical.hostname = appConfig.domain;
    canonical.port = "";
    return NextResponse.redirect(canonical, 308);
  }

  // URL única de anúncios: preserva UTMs e click IDs.
  if (pathname === "/compatibilidade") {
    const destination = request.nextUrl.clone();
    destination.pathname = "/teste";
    return NextResponse.redirect(destination, 308);
  }

  // A raiz do subdomínio é a landing pública. O rewrite mantém
  // https://vip.monitoria.cam/ como URL canônica no navegador.
  if (isVip && pathname === "/") {
    const landing = request.nextUrl.clone();
    landing.pathname = "/vip/landing";
    return NextResponse.rewrite(landing);
  }

  // Autenticação continua canônica no domínio principal.
  if (
    isVip &&
    (
      pathname === "/login" ||
      pathname === "/forgot-password" ||
      pathname.startsWith("/auth/")
    )
  ) {
    const authUrl = request.nextUrl.clone();
    authUrl.protocol = "https:";
    authUrl.hostname = appConfig.domain;
    authUrl.port = "";
    return NextResponse.redirect(authUrl, 307);
  }

  // O dashboard Standard é compartilhado por clientes VIP já ativos.
  // Não redirecionar /dashboard para /vip/dashboard: isso causaria um loop
  // com o encaminhamento da home VIP ativa para a UI canônica Standard.
  // O layout server-side ainda bloqueia VIPs em onboarding e prévias não pagas.

  // A rota interna da landing nunca deve virar URL pública no domínio principal.
  if (isMain && pathname === "/vip/landing") {
    const vipLanding = request.nextUrl.clone();
    vipLanding.protocol = "https:";
    vipLanding.hostname = vipConfig.domain;
    vipLanding.port = "";
    vipLanding.pathname = "/";
    return NextResponse.redirect(vipLanding, 308);
  }

  // The scoped push worker must be public JavaScript even with an expired/MFA-pending session.
  if (pathname === "/onesignal/OneSignalSDKWorker.js") return NextResponse.next();

  // Guias públicos são estáticos e não precisam consultar a sessão.
  if (pathname === helpPath || helpTutorials.some(({ path }) => pathname === path)) {
    return NextResponse.next();
  }

  // Cabeçalho interno substituído pelo proxy: nunca aceitar caminho declarado pelo cliente.
  request.headers.set("x-monitoria-path", pathname);
  request.headers.set("x-monitoria-origin", request.nextUrl.origin);
  return updateSession(request);
}

export const config = {
  // Only audited, independently authenticated machine endpoints on the canonical
  // host skip session middleware. Keep all host checks on preview/Protect/VIP.
  matcher: [
    "/((?!api/(?:agent/(?:config|heartbeat|inference-profile|v103/operational-config|v2/clips/pending|pdv/sale-clips/pending)|cron/(?:event-recovery|billing|trials|camera-health|processes|staff-profiles|operations|routines|ai-usage|assistant-credits|retention|media-retention|avisos|protect|pdv-monitoring|pdv-additional-official|pdv-local-evidence|pdv-sale-gallery|customer-service|cloud-assisted-email|daily-reports|pdv-legacy-contextual|pdv-luna-overdue))/?$).*)",
    { source: "/api/:path*", missing: [{ type: "host", value: "monitoria\\.cam" }] },
  ],
};
