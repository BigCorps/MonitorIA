/** Operator tool: dry-run by default. Never imported by the app or scheduled.
 * Execution requires separate operational approval; queues bounded work only.
 */
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export function backfillPlan(args: string[]) {
  const allowed = new Set(["--organization", "--from", "--to", "--max-events", "--execute", "--approved-project"]);
  const values = new Map<string,string>();
  for (let i=0;i<args.length;i++) {
    const key=args[i];
    if (!allowed.has(key) || values.has(key)) throw new Error("invalid_backfill_arguments");
    if (key==="--execute") values.set(key,"true");
    else { const value=args[++i]; if (!value || value.startsWith("--")) throw new Error("missing_backfill_argument"); values.set(key,value); }
  }
  const organization=values.get("--organization")??"";
  const from=values.get("--from")??"",to=values.get("--to")??"";
  const maxEvents=Number(values.get("--max-events")??100);
  const timestamp=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organization) ||
    !timestamp.test(from) || !timestamp.test(to) || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) ||
    Date.parse(from)>=Date.parse(to) || !Number.isInteger(maxEvents) || maxEvents<1 || maxEvents>5000) throw new Error("invalid_backfill_scope");
  const execute=values.has("--execute");
  if (execute && values.get("--approved-project")!=="xwejfayeackbrilipgrj") throw new Error("explicit_project_approval_required");
  return {organization,from,to,maxEvents,execute};
}

async function main() {
  const plan=backfillPlan(process.argv.slice(2));
  if (!plan.execute) { console.log(JSON.stringify({dryRun:true,...plan,providerCalls:0,authorizationRequired:"separate operational approval before --execute"}));return; }
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL??"",key=process.env.SUPABASE_SERVICE_ROLE_KEY??"";
  if (url!=="https://xwejfayeackbrilipgrj.supabase.co" || !key) throw new Error("approved_server_environment_required");
  const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const deadline=AbortSignal.timeout(30000);let queued=0,batches=0;
  while (queued<plan.maxEvents) {
    deadline.throwIfAborted();
    const limit=Math.min(100,plan.maxEvents-queued);
    const {data,error}=await client.rpc("assistant_enqueue_embedding_backfill_v3",{
      p_organization_id:plan.organization,p_from:plan.from,p_to:plan.to,p_limit:limit,
    }).abortSignal(AbortSignal.any([deadline,AbortSignal.timeout(3000)]));
    if (error || !Number.isInteger(data) || data<0 || data>limit) throw new Error("backfill_queue_unavailable");
    queued+=data;batches++;
    if (!data) break;
  }
  console.log(JSON.stringify({queued,batches,providerCalls:0,bounded:true}));
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(()=>{console.error("backfill_not_completed; inspect approved environment; no automatic retry");process.exitCode=1;});
}
