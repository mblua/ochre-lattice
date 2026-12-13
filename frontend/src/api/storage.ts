/** Store integer amounts exactly, including token quantities larger than 2^53. */
export function encode(value: unknown) {
  return JSON.stringify(value, (_, v) => typeof v === "bigint" ? { bigint: String(v) } : v);
}

export function decode(value: string) {
  return JSON.parse(value, (_, v) => v && typeof v.bigint === "string" ? BigInt(v.bigint) : v);
}
