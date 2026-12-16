/**
 * The Host check (app standard, "App contract").
 *
 * A request is answered only when its `Host` names this app: the host of
 * `PUBLIC_URL`, or a loopback name when the app listens on loopback. Binding to
 * an address alone does not stop DNS rebinding: a page anywhere can point a name
 * it controls at this server, and the browser then sends that name as the host.
 */

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])

/** The host without its port. An IPv6 literal keeps its brackets. */
export function hostnameOf(host: string): string {
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1)
  const colon = host.lastIndexOf(":")
  return colon === -1 ? host : host.slice(0, colon)
}

/** Whether an address or name is loopback: `localhost`, `127.0.0.0/8` or `::1`. */
export function isLoopbackName(name: string): boolean {
  const lower = name.toLowerCase()
  return LOOPBACK_NAMES.has(lower) || /^127(\.\d{1,3}){3}$/.test(lower)
}

export interface HostPolicy {
  /** The app's external URL. Its `host` (name and non-default port) is always accepted. */
  readonly publicUrl: URL
  /** Accept any loopback name, on any port. True when the app listens on loopback. */
  readonly allowLoopback: boolean
}

export function isAllowedHost(header: string | null | undefined, policy: HostPolicy): boolean {
  if (header === null || header === undefined || header === "") return false
  const host = header.toLowerCase()
  if (host === policy.publicUrl.host.toLowerCase()) return true
  return policy.allowLoopback && isLoopbackName(hostnameOf(host))
}
