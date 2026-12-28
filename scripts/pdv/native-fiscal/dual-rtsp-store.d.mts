export const pgStorage: any;
export function pgRpc(name: string, args: Record<string, unknown>): Promise<{data: boolean; error: null}>;
export function verifyNativeRows(): string;
export function seedFiscalRows(entries: readonly any[]): void;
export function fiscalForTerminal(terminal: string): any[];
