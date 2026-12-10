import { candidatePath } from "./contract";

export function candidateOnboardingEnabled(env: Record<string, string | undefined> = process.env) {
  return env.VERCEL_ENV !== "production" && env.MONITORIA_ONBOARDING_CANDIDATE_ENABLED === "1";
}

export function isAnonymousCandidateEntry(pathname: string) {
  return pathname === candidatePath && candidateOnboardingEnabled();
}
