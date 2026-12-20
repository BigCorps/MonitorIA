import type {SupabaseClient} from "@supabase/supabase-js";
import {authorizeLocalPdvClip} from "../pdv/local-receipt-clip-queue";
import {parseTemporalZone} from "./temporal-zone";
import {createPhase2dShadowAuthority} from "./phase2d-shadow-authority";

// The only candidate factory intended for a real backend (still not connected
// to any route). The caller must run with service-role and bounded fetch.
export function canonicalPhase2dShadowAuthority(db:SupabaseClient){
 return createPhase2dShadowAuthority(db,{authorizeLocalPdvClip,parseTemporalZone});
}
