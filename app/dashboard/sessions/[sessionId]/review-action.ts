"use server";
import {revalidatePath} from "next/cache";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {parsePeriodDecision,type SaveResult} from "@/src/pdv-legal/rubi-human-review";
import {saveHumanPeriodReview} from "@/src/pdv-legal/rubi-human-review-service";

export async function recordPeriodReview(_previous:SaveResult,form:FormData):Promise<SaveResult>{
 try{
  const input=parsePeriodDecision(form);if(!input)return "invalid";
  const user=await getAuthenticatedUser();if(!user)return "unavailable";
  const org=await getCurrentOrganization(user.id);if(!org)return "unavailable";
  const state=await saveHumanPeriodReview(user.id,org.id,input);
  if(state==="saved")revalidatePath("/dashboard/sessions/"+input.session);
  return state;
 }catch{return "unavailable";}
}
