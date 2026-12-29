/** Safe data for the browser. No upstream responses, credentials or customer fields. */
export type TouchPaySite = { id: string; name: string };
export type TouchPayPointView = { id: number; localName: string; machineBoxId: number | null };
export type TouchPaySummary = {
  day: string;
  saleCount: number;
  lineCount: number;
  unitCount: number;
  totalCents: number;
};
export type TouchPayConnection = {
  id: string;
  revision: string;
  siteId: string;
  point: TouchPayPointView;
  summary: TouchPaySummary;
};
export type TouchPayProps = {
  sites: TouchPaySite[];
  connections: TouchPayConnection[];
  yesterday: string;
};
export type TouchPayResult =
  | { status: "choose"; message: string; points: TouchPayPointView[] }
  | {
      status: "review";
      message: string;
      point: TouchPayPointView;
      summary: TouchPaySummary;
      proof: string;
      replacing: boolean;
    }
  | { status: "empty"; message: string; point: TouchPayPointView; summary: TouchPaySummary }
  | { status: "error" | "removed" | "saved"; message: string };
