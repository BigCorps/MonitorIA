import ProtectCentral, { type ProtectSearchParams } from "@/app/protect/central/Central";
export const dynamic = "force-dynamic";
export const metadata = { title: "MonitorIA Protect", robots: { index: false, follow: false } };
export default function Page({ searchParams }: { searchParams: Promise<ProtectSearchParams> }) { return <ProtectCentral searchParams={searchParams} dashboard />; }
