// No dependencies: also used by the coordinator and Vercel build guard.
const css = new Set([
  "src/components/landing/landing.module.css",
  "src/components/landing/play-store.module.css",
  "app/dashboard/dashboard-section-tabs.module.css",
  "app/dashboard/profile/profile.module.css",
  "app/dashboard/profile/mcp-connections/mcp-connections.module.css",
]);
const jsx = new Set([
  "src/components/landing/hero.tsx",
  "app/dashboard/profile/page.tsx",
  "app/dashboard/profile/mcp-connections/mcp-connection-guide.tsx",
  "app/dashboard/dashboard-section-tabs.tsx",
]);
export const navigationPath = "app/dashboard/dashboard-navigation.ts";
export function visualKind(path) {
  if (css.has(path)) return "css";
  if (jsx.has(path)) return "jsx";
  if (path === navigationPath) return "navigation";
  return null;
}
export function isFastVisualPaths(files) {
  if (!Array.isArray(files) || files.length === 0 || files.length > 8) return false;
  const seen = new Set();
  let changed = 0;
  for (const f of files) {
    if (f?.status !== "modified" || !visualKind(f.filename) || seen.has(f.filename)
        || !Number.isSafeInteger(f.additions) || f.additions < 0
        || !Number.isSafeInteger(f.deletions) || f.deletions < 0
        || f.additions + f.deletions === 0) return false;
    seen.add(f.filename);
    changed += f.additions + f.deletions;
  }
  return changed <= 120;
}
