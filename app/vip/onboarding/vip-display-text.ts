/** Repair identifiable UTF-8/Windows-1252 display corruption, never stored data. */
const windows1252 = new Map<number, number>([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
  [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);
const corruption = /(?:[ÃÂ][\u0080-\u00bf\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2010-\u203a\u20ac\u2122]|â[€\u0080-\u009f]|ðŸ)/g;
const count = (value: string) => [...value.matchAll(corruption)].length;
export function vipDisplayText(value: string): string {
  let result = value;
  for (let pass = 0; pass < 2 && count(result); pass++) {
    const bytes = [...result].map(char => windows1252.get(char.codePointAt(0)!) ?? char.codePointAt(0)!);
    if (bytes.some(byte => byte > 255)) break;
    try {
      const candidate = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
      if (count(candidate) >= count(result)) break;
      result = candidate;
    } catch { break; }
  }
  return result;
}
