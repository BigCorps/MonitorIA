export type PushContext = {
  ok: true;
  status: "ready" | "configuration_pending" | "origin_unavailable";
  appId: string | null;
  origin: string;
  registrationEnabled: boolean;
  deliveryEnabled: false;
  externalId?: string;
  sessionKey?: string;
};
export type PushState = {
  phase: "idle" | "preparing" | "permission_required" | "confirmation_required" | "verified" | "revoked" | "unavailable";
  permission: boolean;
  optedIn: boolean;
  subscriptionId: string | null;
  identityConfirmed: boolean;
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
      optedIn: boolean;
      optIn(): Promise<void>;
      optOut(): Promise<void>;
      addEventListener(event: "change", listener: () => void): void;
      removeEventListener(event: "change", listener: () => void): void;
    };
  };
  Notifications: {
    permission: boolean;
    requestPermission(): Promise<void>;
  };
}
