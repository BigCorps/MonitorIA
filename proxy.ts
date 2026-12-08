import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/src/lib/supabase/proxy";
import { appConfig } from "@/src/lib/app-config";
import { vipConfig } from "@/src/vip/config";
import { isolatedInferencePreview } from "@/src/inference-homolog/preview";

const protectPilotHost = "monitoria-protect-casa-verde.vercel.app";

export async function proxy(request: NextRequest) {
  const hostname = request.nextUrl.hostname.toLowerCase();
  const pathname = request.nextUrl.pathname;
  if (process.env.MONITORIA_INFERENCE_HOMOLOG_ONLY === "1") {
    if (!isolatedInferencePreview()) return new NextResponse(null,{status:503});
    const staticPilot = ["/api/agent/pair","/api/agent/installation/enroll","/api/agent/config","/api/agent/heartbeat","/api/agent/v2/clips/pending",
      "/api/internal/inference-pilot","/api/internal/inference-health","/internal/inference/telemetry","/internal/inference/dashboard"];
    if (staticPilot.includes(pathname) ||
        /^\/api\/agent\/cameras\/[0-9a-f-]{36}\/(session|status)$/.test(pathname) ||
        /^\/api\/agent\/v2\/cameras\/[0-9a-f-]{36}\/events$/.test(pathname)) return NextResponse.next();
    return new NextResponse(null,{status:404,headers:{"Cache-Control":"no-store"}});
  }

  if (hostname === protectPilotHost) {
    const pair = pathname === "/api/protect/pilot/pair" && ["GET", "POST"].includes(request.method);
    const push = pathname === "/api/protect/pilot/push" && request.method === "POST";
    if (process.env.VERCEL_ENV === "preview" && (pair || push)) return NextResponse.next();
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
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

  // Cabeçalho interno substituído pelo proxy: nunca aceitar caminho declarado pelo cliente.
  request.headers.set("x-monitoria-path", pathname);
  request.headers.set("x-monitoria-origin", request.nextUrl.origin);
  if (pathname === "/vip/homologacao" || pathname === "/api/vip/inference-history") {
    const response = await updateSession(request);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Content-Security-Policy", [
      "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:", "connect-src 'self'", "frame-ancestors 'none'",
      "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'self'",
    ].join("; "));
    return response;
  }
  return updateSession(request);
}

export const config = {
  matcher: ["/:path*"],
};
