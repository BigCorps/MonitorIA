import { redirect } from "next/navigation";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createClient } from "@/src/lib/supabase/server";
/** A service-role read/write requires the operator's current session, not only a stale JWT email. */
export async function requireCustomerServiceOperator(){
 const user=await requireInternalOperator();
 const db=await createClient(),session=await db.rpc("aviso_select_organization");
 if(session.error)redirect("/login?next=%2Fdashboard%2Fadmin%2Fcustomers%2Fentregas");
 return user;
}
