import ProtectCentral, { type ProtectSearchParams } from "./Central";
export const dynamic = "force-dynamic";
export const metadata = { title: "Central Protect", robots: { index: false, follow: false } };
export default function Page({ searchParams }: { searchParams: Promise<ProtectSearchParams> }) { return <ProtectCentral searchParams={searchParams} />; }
