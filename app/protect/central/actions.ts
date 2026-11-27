"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectAccount } from "../commercial";

const plan = z.enum(["monthly", "annual"]);
const siteId = z.string().uuid();
const name = z.string().trim().min(1).max(160);

export async function createProtectSite(form: FormData) {
  const account = await protectAccount();
  if (!account.canManage) redirect("/protect/central?notice=permission");
  if (form.get("organization_id") !== account.organizationId) redirect("/protect/central?notice=organization_changed");
  const parsed = name.safeParse(form.get("name"));
  if (!parsed.success) redirect("/protect/central?notice=site_name");

  // Keep the existing sites table and its authorization policies as source of truth.
  const { error } = await account.supabase.from("sites").insert({
    organization_id: account.organizationId,
    name: parsed.data,
  });
  redirect(error ? "/protect/central?notice=site_failed" : "/protect/central?notice=site_created");
}

export async function createProtectOrder(form: FormData) {
  const account = await protectAccount();
  if (!account.canManage) redirect("/protect/central?notice=permission");
  if (form.get("organization_id") !== account.organizationId) redirect("/protect/central?notice=organization_changed");
  const request = siteId.safeParse(form.get("request_id"));
  if (!request.success) redirect("/protect/central?notice=selection");

  const sites: { site_id: string; plan: z.infer<typeof plan> }[] = [];
  for (const [key, value] of form) {
    if (!key.startsWith("plan:") || value === "") continue;
    const id = siteId.safeParse(key.slice(5));
    const choice = plan.safeParse(value);
    if (!id.success || !choice.success || sites.length >= 200) redirect("/protect/central?notice=selection");
    sites.push({ site_id: id.data, plan: choice.data });
  }
  if (sites.length === 0) redirect("/protect/central?notice=selection");

  // The database rechecks membership and ownership, and computes amounts.
  const { data, error } = await createAdminClient().rpc("protect_create_order", {
    p_actor: account.userId,
    p_org: account.organizationId,
    p_request_id: request.data,
    p_sites: sites,
  });
  const order = siteId.safeParse(data);
  if (error || !order.success) redirect("/protect/central?notice=order_failed");
  redirect("/protect/central?order=" + order.data);
}
