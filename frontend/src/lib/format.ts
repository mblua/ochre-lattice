/** Lovelace per ADA. */
export const LOVELACE_PER_ADA = 1_000_000n;

const ADA_RE = /^(\d{1,15})(?:\.(\d{1,6}))?$/;

/**
 * Parse an ADA amount typed by a person ("12", "12.5", "0.000001") into
 * lovelace, exactly (no floating point). Throws on anything else.
 */
export function parseAda(input: string): bigint {
  const s = input.trim().replace(/,/g, "");
  const m = ADA_RE.exec(s);
  if (!m) throw new Error(`"${input}" is not a valid ADA amount (up to 6 decimals)`);
  const whole = BigInt(m[1]);
  const frac = BigInt((m[2] ?? "").padEnd(6, "0"));
  return whole * LOVELACE_PER_ADA + frac;
}

/** Format lovelace as ADA, e.g. 12_500_000n -> "12.5". Trailing zeros dropped. */
export function formatAda(lovelace: bigint): string {
  const neg = lovelace < 0n;
  const abs = neg ? -lovelace : lovelace;
  const whole = abs / LOVELACE_PER_ADA;
  const frac = (abs % LOVELACE_PER_ADA).toString().padStart(6, "0").replace(/0+$/, "");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${frac ? "." + frac : ""}`;
}

/** Parse a whole-number token quantity. Throws on decimals or negatives. */
export function parseQuantity(input: string): bigint {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d{1,20}$/.test(s)) throw new Error(`"${input}" is not a whole, non-negative number`);
  return BigInt(s);
}

/** Shorten a long hex or bech32 string for display: "addr_test1qz…k9f3". */
export function shorten(s: string, head = 10, tail = 6): string {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/** Local date-time string for a POSIX-ms timestamp. */
export function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Convert a value from <input type="datetime-local"> to POSIX ms. */
export function datetimeLocalToMs(value: string): number {
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) throw new Error("Pick a valid date and time");
  return ms;
}

/** Convert POSIX ms to a value for <input type="datetime-local"> (local time). */
export function msToDatetimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
