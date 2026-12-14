/**
 * UUIDv7 (RFC 9562 §5.7) from Web Crypto: 48 bits of Unix milliseconds, the
 * version, 74 random bits and the variant. Every primary key is one. It
 * sorts by creation time, so inserts stay ordered, and reveals nothing about
 * how many rows exist.
 *
 * Shared code: `crypto.getRandomValues` only, so it runs unchanged on Workers and on Node.
 */

export function uuidv7(now: number = Date.now()): string {
  if (!Number.isInteger(now) || now < 0 || now > 0xffff_ffff_ffff) {
    throw new RangeError(`A UUIDv7 timestamp is 48 bits of milliseconds; got ${now}.`)
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let time = now
  for (let index = 5; index >= 0; index--) {
    bytes[index] = time % 256
    time = Math.floor(time / 256)
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f)
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f)
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
