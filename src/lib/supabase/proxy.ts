import { protectReferralCookieHeader } from "@/src/partners/referral-cookie";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { serverAuthCookieOptions } from "./auth-cookie-options";
import { dashboardContextRequiresLogin, dashboardOriginRedirect, dashboardSessionRecoveryUrl, parseDashboardContext } from "../dashboard-origin";
import { protectEntryDestination } from "@/src/protect/entry";

const protectedPrefixes = [
  "/dashboard",
  "/vip/access",
  "/vip/onboarding",
  "/vip/closing",
  "/vip/dashboard",
  "/onboarding",
  "/reset-password",
  "/auth/mfa",
  "/avisos/e/",
];

const publicAuthPrefixes = ["/login", "/forgot-password"];

function booleanClaim(value: unknown) {
  return value === true || value === "true";
}

function invalidRefreshToken(error: unknown) {
  if (!error || typeof error !== "object") return false;

  const candidate = error as { code?: unknown; message?: unknown };
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const message =
    typeof candidate.message === "string" ? candidate.message : "";

  return (
    code === "refresh_token_not_found" ||
    /invalid refresh token|refresh token not found/i.test(message)
  );
}

function authCookieNames(request: NextRequest) {
  return Array.from(
    new Set(
      request.cookies
        .getAll()
        .map((cookie) => cookie.name)
        .filter((name) => /^sb-[A-Za-z0-9._-]+$/.test(name)),
    ),
  );
}

function expireCookieHeader(name: string, domain?: string) {
  return [
    `${name}=`,
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "SameSite=Lax",
    "Secure",
    domain ? `Domain=${domain}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function clearLegacyHostOnlyAuthCookies(
  response: NextResponse,
  request: NextRequest,
) {
  for (const name of authCookieNames(request)) {
    response.headers.append("Set-Cookie", expireCookieHeader(name));
  }
  return response;
}

function clearInvalidAuthCookies(
  response: NextResponse,
  request: NextRequest,
) {
  for (const name of authCookieNames(request)) {
    response.headers.append("Set-Cookie", expireCookieHeader(name));
    response.headers.append(
      "Set-Cookie",
      expireCookieHeader(name, ".monitoria.cam"),
    );
  }
  return response;
}

function isVipCustomerPath(pathname: string) {
  return (
    pathname.startsWith("/vip/access") ||
    pathname.startsWith("/vip/onboarding") ||
    pathname.startsWith("/vip/closing") ||
    pathname.startsWith("/vip/dashboard")
  );
}

function vipRedirectWithSharedSession(
  request: NextRequest,
  pathname?: string,
  sessionResponse?: NextResponse,
) {
  const destination = pathname ? new URL(pathname, request.url) : request.nextUrl.clone();
  destination.protocol = "https:";
  destination.hostname = "vip.monitoria.cam";
  destination.port = "";

  const redirectResponse = NextResponse.redirect(destination, 307);
  redirectResponse.headers.set("Cache-Control", "private, no-store");
  const shared = serverAuthCookieOptions();

  // Migra sessões host-only já existentes sem exigir logout/login.
  for (const cookie of request.cookies.getAll()) {
    if (!cookie.name.startsWith("sb-")) continue;
    redirectResponse.cookies.set(cookie.name, cookie.value, shared);
  }
  for (const cookie of sessionResponse?.cookies.getAll() ?? []) redirectResponse.cookies.set(cookie);

  return redirectResponse;
}

export async function updateSession(request: NextRequest) {
  // Capture ambiguity before Supabase can refresh and collapse duplicate cookies.
  protectReferralCookieHeader(request.headers);
  let response = NextResponse.next({ request });
  // Refresh cookies must survive every navigation response, including MFA.
  const redirectWithSession = (destination: URL) => {
    const result = NextResponse.redirect(destination, 307);
    for (const cookie of response.cookies.getAll()) result.cookies.set(cookie);
    result.headers.set("Cache-Control", "private, no-store");
    result.headers.set("Vary", "Cookie");
    return result;
  };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response;

  const shared = serverAuthCookieOptions();
  const supabase = createServerClient(url, key, {
    cookieOptions: shared,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, responseHeaders) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value),
        );

        response = NextResponse.next({ request });

        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, {
            ...options,
            ...shared,
          });
        });

        if (responseHeaders) {
          Object.entries(responseHeaders).forEach(([name, value]) => {
            response.headers.set(name, value);
          });
        }
      },
    },
  });

  const { data, error } = await supabase.auth.getClaims();
  const claims =
    data?.claims && typeof data.claims === "object"
      ? (data.claims as Record<string, unknown>)
      : null;

  const signedIn = !error && Boolean(claims?.sub);
  const pathname = request.nextUrl.pathname;
  const currentPath = pathname + request.nextUrl.search;
  const isProtected = protectedPrefixes.some((prefix) =>
    pathname.startsWith(prefix),
  );
  const isPublicAuth = publicAuthPrefixes.some((prefix) =>
    pathname.startsWith(prefix),
  );

  if (invalidRefreshToken(error)) {
    if (
      pathname.startsWith("/auth/confirm") ||
      pathname.startsWith("/auth/callback")
    ) {
      return clearLegacyHostOnlyAuthCookies(
        NextResponse.next({ request }),
        request,
      );
    }

    if (isProtected) {
      const loginUrl = request.nextUrl.clone();

      if (request.nextUrl.hostname.toLowerCase() === "vip.monitoria.cam") {
        loginUrl.protocol = "https:";
        loginUrl.hostname = "monitoria.cam";
        loginUrl.port = "";
      }

      loginUrl.pathname = "/login";
      loginUrl.search = "";
      loginUrl.searchParams.set("next", currentPath);

      return clearInvalidAuthCookies(
        NextResponse.redirect(loginUrl),
        request,
      );
    }

    return clearInvalidAuthCookies(
      NextResponse.next({ request }),
      request,
    );
  }
  let mfaRequired = booleanClaim(claims?.mfa_required);
  if (signedIn && isProtected) {
    const settings = await supabase.rpc("get_current_user_auth_settings");
    if (!settings.error && settings.data?.effective_mfa_required === true) mfaRequired = true;
  }
  const aal = typeof claims?.aal === "string" ? claims.aal : "aal1";

  if (
    signedIn &&
    process.env.VERCEL_ENV === "production" &&
    request.nextUrl.hostname.toLowerCase() === "monitoria.cam" &&
    isVipCustomerPath(pathname)
  ) {
    return vipRedirectWithSharedSession(request, undefined, response);
  }

  if (isProtected && !signedIn) {
    const loginUrl = request.nextUrl.clone();

    if (request.nextUrl.hostname.toLowerCase() === "vip.monitoria.cam") {
      loginUrl.protocol = "https:";
      loginUrl.hostname = "monitoria.cam";
      loginUrl.port = "";
    }

    loginUrl.pathname = "/login";
    loginUrl.search = "";
    loginUrl.searchParams.set("next", currentPath);
    return redirectWithSession(loginUrl);
  }

  if (
    signedIn &&
    mfaRequired &&
    aal !== "aal2" &&
    !pathname.startsWith("/auth/mfa")
  ) {
    const mfaUrl = request.nextUrl.clone();

    if (request.nextUrl.hostname.toLowerCase() === "vip.monitoria.cam") {
      mfaUrl.protocol = "https:";
      mfaUrl.hostname = "monitoria.cam";
      mfaUrl.port = "";
    }

    mfaUrl.pathname = "/auth/mfa";
    mfaUrl.search = "";
    mfaUrl.searchParams.set("next", currentPath);
    return redirectWithSession(mfaUrl);
  }

  if (isPublicAuth && signedIn) {
    const destination = request.nextUrl.clone();
    const next =
      request.nextUrl.searchParams.get("next") || "/dashboard";

    if (mfaRequired && aal !== "aal2") {
      destination.pathname = "/auth/mfa";
      destination.search = "";
      destination.searchParams.set("next", next);
      return redirectWithSession(destination);
    }

    const safeNext =
      next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") && !/[\u0000-\u001f]/.test(next)
        ? next
        : "/dashboard";

    if (
      process.env.VERCEL_ENV === "production" &&
      request.nextUrl.hostname.toLowerCase() === "monitoria.cam" &&
      isVipCustomerPath(safeNext)
    ) {
      return vipRedirectWithSharedSession(request, safeNext, response);
    }

    // URL parsing preserves deep-link query parameters rather than encoding ?
    // into pathname. No session tokens or credentials cross in the URL.
    return redirectWithSession(new URL(safeNext, destination.origin));
  }

  if (signedIn && (pathname === "/dashboard" || pathname.startsWith("/dashboard/") || pathname.startsWith("/avisos/e/"))) {
    const protect = await protectEntryDestination(supabase, pathname);
    if (protect) return redirectWithSession(new URL(protect, request.nextUrl.origin));
    const receipt = pathname.match(/^\/avisos\/e\/([0-9a-f-]{36})$/i)?.[1];
    const { data: raw, error: contextError } = await supabase.rpc("current_dashboard_context", receipt ? { p_receipt: receipt } : {});
    // getClaims verifies a still-signed JWT, but the server session can already
    // be revoked or expired. Clear the rejected browser's cookies only, then
    // return to the existing login origin; never bypass the live-session RPC.
    if (dashboardContextRequiresLogin(contextError)) {
      const login = NextResponse.redirect(dashboardSessionRecoveryUrl(request.url), 307);
      login.headers.set("Cache-Control", "private, no-store");
      login.headers.set("Vary", "Cookie");
      return clearInvalidAuthCookies(login, request);
    }
    const context = !contextError ? parseDashboardContext(raw) : null;
    // A transient lookup failure must not initialize an app on an unknown track.
    if (!context) {
      const unavailable = new NextResponse("Não foi possível verificar sua empresa. Atualize a página em instantes.", { status: 503, headers: { "Cache-Control": "private, no-store" } });
      for (const cookie of response.cookies.getAll()) unavailable.cookies.set(cookie);
      return unavailable;
    }
    const destination = dashboardOriginRedirect(request.url, context, process.env.VERCEL_ENV === "production");
    if (destination) {
      // Existing host-only sessions are moved to the shared domain only after
      // validated auth + live membership. Preserve refreshed values as well.
      const redirectResponse = redirectWithSession(destination);
      for (const cookie of request.cookies.getAll()) {
        if (/^sb-[A-Za-z0-9._-]+$/.test(cookie.name)) redirectResponse.cookies.set(cookie.name, cookie.value, shared);
      }
      return clearLegacyHostOnlyAuthCookies(redirectResponse, request);
    }
  }

  if (signedIn && (pathname === "/onboarding" || pathname === "/onboarding/complete")) {
    const protect = await protectEntryDestination(supabase, pathname);
    if (protect) return redirectWithSession(new URL(protect, request.nextUrl.origin));
  }

  return response;
}


