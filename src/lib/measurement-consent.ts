"use client";
import { ANALYTICS_CONSENT_STORAGE_KEY } from "@/src/lib/analytics";
type Choice = "granted" | "denied";
let memory: Choice | null = null;
export function measurementChoice(): Choice | null {
  if (typeof window === "undefined") return null;
  if (memory) return memory;
  try {
    const value = localStorage.getItem(ANALYTICS_CONSENT_STORAGE_KEY);
    if (value === "granted" || value === "denied") return value;
  } catch { /* in-app browsers can deny storage */ }
  try {
    const value = document.cookie.split(";").map(v=>v.trim()).find(v=>v.startsWith(ANALYTICS_CONSENT_STORAGE_KEY+"="))?.split("=")[1];
    if (value === "granted" || value === "denied") return value;
  } catch { /* explicit decision remains in memory */ }
  return null;
}
export function saveMeasurementChoice(granted: boolean) {
  memory = granted ? "granted" : "denied";
  try { localStorage.setItem(ANALYTICS_CONSENT_STORAGE_KEY, memory); } catch {}
  try {
    document.cookie = ANALYTICS_CONSENT_STORAGE_KEY+"="+memory+"; Path=/; Max-Age=15552000; SameSite=Lax; Secure";
  } catch {}
}
