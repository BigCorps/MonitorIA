import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {dailyFileUploadEnabled,dailyFileUploadRepository} from "@/src/lib/sales-file-upload-data";
import {handleDailyFileUpload} from "@/src/pdv/file-upload-boundary";

export const runtime="nodejs";
export async function POST(request:Request){
 return handleDailyFileUpload(request,{
  enabled:dailyFileUploadEnabled(),
  authenticate:async()=>{
   const user=await getAuthenticatedUser();if(!user)return null;
   const org=await getCurrentOrganization(user.id);
   return {actorId:user.id,organizationId:org?.id??"",role:org?.role??""};
  },
  repository:()=>dailyFileUploadRepository(),
 });
}
