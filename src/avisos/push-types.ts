export type PushContext = {
  ok: true;
  status: "ready" | "configuration_pending" | "origin_unavailable";
  appId: string | null;
  origin: string;
  registrationEnabled: boolean;
  deliveryEnabled: false;
  externalId?: string;
  generation?: number;
  expiresAt?: string;
  sessionKey?: string;
};
export type PushPermission = "default" | "granted" | "denied" | "unsupported";
export class PushClientError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
export type PushState = {
  phase: "idle" | "revalidation_pending" | "preparing" | "permission_required" | "confirmation_required" | "verified" | "revoked" | "unavailable";
  permission: PushPermission;
  optedIn: boolean;
  subscriptionId: string | null;
  identityConfirmed: boolean;
  failureCode?: string;
};
export interface OneSignalV16 {
  init(options: Record<string, unknown>): Promise<void>;
  setConsentRequired(value: boolean): Promise<void> | void;
  setConsentGiven(value: boolean): Promise<void> | void;
  login(externalId: string): Promise<void>;
  logout(): Promise<void>;
  User: {
    externalId: string | null;
    addEventListener(event: "change", listener: () => void): void;
    removeEventListener(event: "change", listener: () => void): void;
    PushSubscription: {
      id: string | null;
      token?: string | null;
      optedIn: boolean;
      optIn(): Promise<void>;
      optOut(): Promise<void>;
      addEventListener(event: "change", listener: () => void): void;
      removeEventListener(event: "change", listener: () => void): void;
    };
  };
  Notifications: {
    permission: boolean;
    addEventListener(event: "permissionChange", listener: () => void): void;
    removeEventListener(event: "permissionChange", listener: () => void): void;
    requestPermission(): Promise<void>;
  };
}

