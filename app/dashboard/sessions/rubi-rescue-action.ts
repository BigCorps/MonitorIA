"use server";
import {listRubiRescues} from "@/src/pdv-legal/rubi-rescue-service";
export async function loadRubiRescues(){
 return listRubiRescues();
}
