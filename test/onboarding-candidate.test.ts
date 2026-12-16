import assert from "node:assert/strict";
import test from "node:test";
import { draftLifetimeMs, resumableDraft, candidateCommercialChoice } from "../src/onboarding/candidate/contract";
import { candidateOnboardingEnabled } from "../src/onboarding/candidate/flag";

const draft = {
  version: 1,
  savedAt: 1000,
  stage: "connect",
  quantity: 4,
  plan: "standard",
  platform: "cloud",
  company: "Minha empresa",
  method: "advanced",
  equipment: "dvr_nvr",
};

test("candidate onboarding stays off by default and in production", () => {
  assert.equal(candidateOnboardingEnabled({}), false);
  assert.equal(candidateOnboardingEnabled({ VERCEL_ENV: "production", MONITORIA_ONBOARDING_CANDIDATE_ENABLED: "1" }), false);
  assert.equal(candidateOnboardingEnabled({ VERCEL_ENV: "preview", MONITORIA_ONBOARDING_CANDIDATE_ENABLED: "1" }), true);
});

test("resume keeps a valid stage, refuses foreign fields and expires the local draft", () => {
  assert.deepEqual(resumableDraft(draft, 2000), draft);
  assert.equal(resumableDraft({ ...draft, company: " " }, 2000)?.stage, "company");
  assert.equal(resumableDraft({ ...draft, platform: undefined }, 2000)?.stage, "platform");
  assert.equal(resumableDraft({ ...draft, password: "local-camera-secret" }, 2000), null);
  assert.equal(resumableDraft(draft, 1001 + draftLifetimeMs), null);
});

test("staged trial contract accepts legacy rows and protects the seven-day window", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFileSync } = await import("node:fs");
  const db = new PGlite();
  try {
    await db.exec(`
      create type public.trial_run_status as enum
        ('draft', 'ready', 'running', 'capture_completed', 'exploration', 'converted', 'expired', 'purged');
      create table cameras (id integer primary key);
      insert into cameras values (1);
      create table trial_runs (
        trial_mode text not null, trial_version smallint not null, duration_minutes integer not null,
        max_cameras integer not null, selected_plan_code text, vip_project_id uuid, sales_invite_id uuid,
        status trial_run_status not null, camera_id integer references cameras on delete set null,
        capture_started_at timestamptz, capture_ends_at timestamptz,
        constraint trial_runs_duration_minutes_check check (duration_minutes between 15 and 1440),
        constraint trial_runs_mode_contract_check check (
          (trial_mode = 'self_service' and duration_minutes = 1440 and max_cameras = 1)
          or (trial_mode = 'sales_assisted' and duration_minutes = 60 and max_cameras between 1 and 6)
        )
      );
      insert into trial_runs values
        ('self_service', 1, 1440, 1, null, null, null, 'draft', null, null, null),
        ('self_service', 2, 1440, 1, null, null, null, 'draft', null, null, null),
        ('sales_assisted', 1, 60, 6, 'intensive', null, null, 'draft', null, null, null);
    `);
    await db.exec(readFileSync(new URL("../docs/operations/monitoria-2/trial-seven-days-candidate.sql", import.meta.url), "utf8"));
    const insert = (options: string) => db.exec(`insert into trial_runs values (${options})`);
    await assert.rejects(insert("'self_service', 3, 10080, 1, null, null, null, 'draft', 1, null, null"), /trial_runs_mode_contract_check/);
    await assert.rejects(insert("'self_service', 3, 10080, 2, 'intensive', null, null, 'draft', 1, null, null"), /trial_runs_mode_contract_check/);
    await assert.rejects(insert("'self_service', 2, 10080, 1, 'intensive', null, null, 'draft', 1, null, null"), /trial_runs_mode_contract_check/);
    await assert.rejects(insert("'self_service', 3, 10080, 1, 'intensive', null, null, 'running', 1, null, null"), /trial_runs_mode_contract_check/);
    await insert("'self_service', 3, 10080, 1, 'intensive', null, null, 'draft', 1, null, null");
    await assert.rejects(db.exec(`update trial_runs set status='running', capture_started_at=now(),
      capture_ends_at=now()+interval '24 hours' where trial_version=3`), /trial_runs_mode_contract_check/);
    await assert.rejects(db.exec(`update trial_runs set capture_started_at=now(),
      capture_ends_at=now()+interval '168 hours' where trial_version=3`), /trial_runs_mode_contract_check/);
    await db.exec(`update trial_runs set status='running', capture_started_at=now(),
      capture_ends_at=now()+interval '168 hours' where trial_version=3`);
    await db.exec("update trial_runs set status='expired' where trial_version=3; delete from cameras where id=1");
    const { rows } = await db.query("select status, camera_id from trial_runs where trial_version = 3");
    assert.deepEqual(rows, [{ status: "expired", camera_id: null }]);
  } finally {
    await db.close();
  }
});

test("landing suggestion is respected but explicit camera choice wins", () => {
  assert.equal(candidateCommercialChoice(undefined, "standard", true), "standard");
  assert.equal(candidateCommercialChoice("off", "standard", true), "off");
  assert.equal(candidateCommercialChoice(undefined, "basic", false), "off");
  assert.equal(candidateCommercialChoice("intensive", "basic", false), "intensive");
  assert.equal(candidateCommercialChoice(undefined, undefined, true), "off");
});
