import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/20261013195000_standard_self_service_multicamera.sql", "utf8");
const action = readFileSync("app/dashboard/commercial-choice/actions.ts", "utf8");

describe("Standard multi-camera self-service", () => {
  it("reuses the proven multicamera trial contract without creating a VIP project", () => {
    expect(sql).toContain("choose_standard_multicamera_trial_v1");
    expect(sql).toContain("trial_mode = 'sales_assisted'");
    expect(sql).toContain('"standardTrial":"multicamera_60m"');
    expect(sql).toContain("v_trial.capture_started_at is not null");
    expect(sql).toContain("vip_trial_managed_separately");
  });
  it("does not grant anonymous or PUBLIC execution", () => {
    expect(sql).toContain("revoke all on function");
    expect(sql).toContain("to authenticated;");
    expect(sql).toContain("private.monitoria_billing_manager");
  });
  it("starts only through a named authenticated server action", () => {
    expect(action).toContain("requireAuthenticatedUser");
    expect(action).toContain("choose_standard_multicamera_trial_v1");
  });
});
