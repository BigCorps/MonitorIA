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
const legacyByte = (char: string) => {
  const point = char.codePointAt(0)!;
  return windows1252.get(point) ?? (point <= 255 ? point : null);
};

export function vipDisplayText(value: string): string {
  let result = value;
  for (let pass = 0; pass < 2; pass++) {
    const chars = [...result];
    let candidate = "";
    let changed = false;
    for (let index = 0; index < chars.length; index++) {
      const first = legacyByte(chars[index]);
      const length = first !== null && first >= 0xc2 && first <= 0xdf ? 2
        : first !== null && first >= 0xe0 && first <= 0xef ? 3
        : first !== null && first >= 0xf0 && first <= 0xf4 ? 4 : 0;
      const bytes = chars.slice(index, index + length).map(legacyByte);
      if (length && bytes.length === length && bytes.every((byte, offset) =>
        byte !== null && (offset === 0 || (byte >= 0x80 && byte <= 0xbf)))) {
        try {
          const decoded = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes as number[]));
          candidate += decoded;
          index += length - 1;
          changed = true;
          continue;
        } catch { /* Keep invalid/ambiguous sequences unchanged. */ }
      }
      candidate += chars[index];
    }
    if (!changed) break;
    result = candidate;
  }
  return result;
}

// Exact compatibility check for the historical generated-text guard. Its
// case-insensitive hexadecimal rules also consume ordinary "ca" and "da".
const legacyRules: ReadonlyArray<readonly [string, string]> = [
  ["e0", "à"], ["e1", "á"], ["e2", "â"], ["e3", "ã"], ["e7", "ç"],
  ["e8", "è"], ["e9", "é"], ["ea", "ê"], ["ed", "í"], ["f2", "ò"],
  ["f3", "ó"], ["f4", "ô"], ["f5", "õ"], ["fa", "ú"], ["fc", "ü"],
  ["c0", "À"], ["c1", "Á"], ["c2", "Â"], ["c3", "Ã"], ["c7", "Ç"],
  ["c9", "É"], ["ca", "Ê"], ["cd", "Í"], ["d3", "Ó"], ["d4", "Ô"],
  ["d5", "Õ"], ["da", "Ú"],
];
const alpha = "[A-Za-zÀ-ÖØ-öø-ÿ]";
function legacyGeneratedText(value: string): string {
  let result = value;
  for (;;) {
    const previous = result;
    for (const [token, replacement] of legacyRules) {
      result = result.replace(new RegExp(`(${alpha})${token}(${alpha})`, "gi"), `$1${replacement}$2`);
    }
    if (result === previous) return result;
  }
}

/** Use the same event's original analysis only for an exact known corruption. */
export function vipGeneratedEventText(stored: string, original: unknown, humanReviewed: boolean): string {
  if (!humanReviewed && typeof original === "string" && original.length > 0
    && original !== stored && legacyGeneratedText(original) === stored) {
    return vipDisplayText(original);
  }
  return vipDisplayText(stored);
}
