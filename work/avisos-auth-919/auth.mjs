// src/avisos/active-organization.ts
function selectAvisoOrganization(memberships, selected) {
  if (selected) {
    if (!/^[0-9a-f-]{36}$/i.test(selected) || !memberships.some((m) => m.organization_id === selected)) throw Error("active_organization_invalid");
    return selected;
  }
  if (memberships.length !== 1) throw Error(memberships.length ? "active_organization_required" : "organization_required");
  return memberships[0].organization_id;
}

// test/fixtures/avisos-auth.ts
async function createClient() {
  const state = globalThis.__avisosAuth;
  return {
    auth: { getUser: async () => state.user, getClaims: async () => ({ data: { claims: { session_id: "11111111-1111-4111-8111-111111111111" } }, error: null }), mfa: { getAuthenticatorAssuranceLevel: async () => state.assurance } },
    rpc: async (name) => name === "aviso_select_organization" ? { data: state.activeOrganization ?? null, error: null } : state.settings,
    from: (table) => {
      state.lookups.push(table);
      return { select: (columns) => {
        state.columns.push(columns);
        return { eq: (column, userId) => {
          state.filters.push([column, userId]);
          return { limit: async (limit) => {
            state.limits.push(limit);
            return state.memberships;
          } };
        } };
      } };
    }
  };
}

// src/lib/app-config.ts
var whatsappMessage = encodeURIComponent(
  "Ol\xE1! Quero saber mais sobre o MonitorIA.cam para as c\xE2meras do meu neg\xF3cio."
);
var sloganParts = {
  first: "Sua c\xE2mera v\xEA,",
  second: "o MonitorIA lembra!"
};
var appConfig = {
  name: "MonitorIA.cam",
  productName: "MonitorIA",
  sloganParts,
  slogan: `${sloganParts.first} ${sloganParts.second}`,
  description: "Transforme c\xE2meras comuns em uma mem\xF3ria visual pesquis\xE1vel, com acontecimentos organizados por intelig\xEAncia artificial e localiza\xE7\xE3o r\xE1pida do trecho original.",
  shortDescription: "Mem\xF3ria visual pesquis\xE1vel para c\xE2meras de seguran\xE7a comuns.",
  domain: "monitoria.cam",
  url: "https://monitoria.cam",
  company: "BigCorps",
  legal: {
    legalName: "BigCorps Tecnologia LTA",
    tradeName: "Intermedia\xE7\xF5es de Pagamento BigCorps",
    taxId: "14.282.244/0001-19",
    address: "Rua Saguairu, 921/925, Casa Verde, S\xE3o Paulo/SP, CEP 02514-000",
    legalEmail: "contato@bigcorps.com.br",
    privacyEmail: "contato@bigcorps.com.br",
    securityEmail: "contato@bigcorps.com.br",
    institutionalPhone: "+55 11 92682-8418",
    institutionalPhoneHref: "tel:+5511926828418",
    dataOfficer: {
      name: "Ithiel Almeida",
      role: "Software Engineer",
      phone: "+55 11 96995-5552",
      phoneHref: "tel:+5511969955552"
    },
    legalRepresentative: {
      name: "Ithiel Almeida",
      role: "Empres\xE1rio"
    },
    jurisdiction: "Foro da Comarca de S\xE3o Paulo/SP"
  },
  locale: "pt_BR",
  language: "pt-BR",
  whatsappNumber: "5511926828418",
  whatsappUrl: `https://wa.me/5511926828418?text=${whatsappMessage}`,
  version: "1.0.0"
};

// src/vip/config.ts
var vipConfig = {
  productFamily: "monitoria_vip",
  productName: "MonitorIA VIP",
  domain: "vip.monitoria.cam",
  url: "https://vip.monitoria.cam",
  technicalPlanCode: "intensive",
  minimumPackageCameras: 10,
  assistedTrial: {
    durationMinutes: 60,
    maxCameras: 6
  }
};

// src/avisos/push-config.ts
var APPS = [
  { variant: "standard", origin: appConfig.url, appId: "1cb0d906-83af-45b4-9763-38e4cc01cf4e" },
  { variant: "vip", origin: vipConfig.url, appId: "6857c8d2-8ed4-407c-962c-5ed295cebddd" }
];

// src/avisos/push-server.ts
var PushAccessError = class extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
  status;
  code;
};

// src/lib/dashboard-origin.ts
function parseDashboardContext(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value;
  if (typeof v.selectionRequired !== "boolean") return null;
  if (v.organizationId === null && v.variant === null) return { organizationId: null, variant: null, selectionRequired: v.selectionRequired };
  if (typeof v.organizationId !== "string" || !/^[0-9a-f-]{36}$/i.test(v.organizationId) || !["standard", "vip"].includes(String(v.variant))) return null;
  return { organizationId: v.organizationId, variant: v.variant, selectionRequired: false };
}

// src/avisos/push-auth.ts
async function requirePushActor(request) {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new PushAccessError(401, "authentication_required");
  const settings = await supabase.rpc("get_current_user_auth_settings");
  if (settings.error || !settings.data || typeof settings.data !== "object" || Array.isArray(settings.data) || typeof settings.data.effective_mfa_required !== "boolean") throw new PushAccessError(503, "auth_unavailable");
  const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error || !["aal1", "aal2"].includes(assurance.data?.currentLevel ?? "")) throw new PushAccessError(503, "auth_unavailable");
  if (settings.data.effective_mfa_required === true && assurance.data?.currentLevel !== "aal2") throw new PushAccessError(403, "mfa_required");
  const memberships = await supabase.from("organization_members").select("organization_id").eq("user_id", data.user.id).limit(101);
  if (memberships.error || !Array.isArray(memberships.data)) throw new PushAccessError(503, "organization_unavailable");
  if (memberships.data.length > 100) throw new PushAccessError(403, "active_organization_required");
  let selected = request?.headers.get("x-monitoria-organization");
  if (!selected && memberships.data.length > 1) {
    const context = await supabase.rpc("aviso_select_organization");
    if (!context.error && typeof context.data === "string") selected = context.data;
  }
  let organizationId;
  try {
    organizationId = selectAvisoOrganization(memberships.data, selected);
  } catch (error2) {
    throw new PushAccessError(403, error2 instanceof Error ? error2.message : "organization_unavailable");
  }
  if (request) {
    const origin = new URL(request.url).origin;
    if (["https://monitoria.cam", "https://vip.monitoria.cam"].includes(origin)) {
      const routing = await supabase.rpc("current_dashboard_context");
      const context = !routing.error ? parseDashboardContext(routing.data) : null;
      if (!context || context.organizationId !== organizationId) throw new PushAccessError(409, "push_context_changed");
      const expected = context.variant === "vip" ? "https://vip.monitoria.cam" : "https://monitoria.cam";
      if (origin !== expected) throw new PushAccessError(409, "push_origin_mismatch");
    }
  }
  const claims = await supabase.auth.getClaims();
  const sessionId = claims.data?.claims?.session_id;
  if (claims.error || typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId)) throw new PushAccessError(401, "authentication_required");
  return { userId: data.user.id, organizationId, sessionId };
}
export {
  requirePushActor
};
