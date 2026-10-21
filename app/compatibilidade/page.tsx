import {redirect} from "next/navigation";
/** The proxy 308 preserves UTM parameters for the legacy URL. */
export default function LegacyCompatibilityPage(){redirect("/teste");}
