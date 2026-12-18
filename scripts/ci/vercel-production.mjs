import { pathToFileURL } from "node:url";

export const projectId = "prj_5YEoHm2nwgMhcQZooDGSYm4okdvk";
const productionDomains = ["monitoria.cam", "vip.monitoria.cam", "monitoria.bigcorps.com.br"];
export const isSha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
export const isDeploymentId = value => typeof value === "string" && /^dpl_[a-zA-Z0-9]+$/.test(value);

export function vercelClient({ token, teamId, request = fetch }) {
  if (!token || !/^team_[a-zA-Z0-9]+$/.test(teamId ?? "")) throw Error("Missing Vercel credentials or team");
  return async (path, { query, body } = {}) => {
    const url = new URL("https://api.vercel.com");
    url.pathname = path;
    url.search = new URLSearchParams({ ...query, teamId }).toString();
    const response = await request(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const error = Error(`Vercel request rejected (HTTP ${response.status})`);
      error.status = response.status;
      throw error;
    }
    const data = await response.text();
    return data ? JSON.parse(data) : null;
  };
}

export function productionSource(deployment, id) {
  const git = deployment?.gitSource;
  const matchingGit = git?.type === "github" && git.ref === "main"
    && (git.repoId != null ? String(git.repoId) === "1315024254" : git.org === "BigCorps" && git.repo === "MonitorIA");
  if (!isDeploymentId(id) || deployment?.id !== id || deployment.projectId !== projectId
      || deployment.target !== "production" || !matchingGit || !isSha(git.sha)) {
    throw Error("Deployment is not a verified Git production source for MonitorIA");
  }
  return { id, sha: git.sha };
}

export function readDeployment(vercel, id) {
  if (!isDeploymentId(id)) throw Error("Invalid deployment ID");
  return vercel(`/v13/deployments/${id}`, { query: { withGitRepoInfo: "true" } });
}

export async function readPublishedProduction(vercel) {
  const ids = await Promise.all(productionDomains.map(async domain => {
    const alias = await vercel(`/v4/aliases/${domain}`);
    if (alias?.alias !== domain || alias.projectId !== projectId || alias.redirect || alias.deletedAt
        || !isDeploymentId(alias.deploymentId) || (alias.deployment && alias.deployment.id !== alias.deploymentId)) {
      throw Error("Production alias is missing or does not belong to MonitorIA");
    }
    return alias.deploymentId;
  }));
  if (new Set(ids).size !== 1) throw Error("Production domains disagree; a promotion may still be in progress");
  const deployment = await readDeployment(vercel, ids[0]);
  const published = productionSource(deployment, ids[0]);
  if (deployment.readyState !== "READY" || deployment.readySubstate !== "PROMOTED") {
    throw Error("Production aliases do not resolve to a fully promoted deployment");
  }
  return published;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const vercel = vercelClient({ token: process.env.VERCEL_API_TOKEN, teamId: process.env.VERCEL_TEAM_ID });
    const { sha } = await readPublishedProduction(vercel);
    console.log(`sha=${sha}`);
  } catch {
    console.error("Published production SHA unavailable; web qualification will run in full.");
  }
}
