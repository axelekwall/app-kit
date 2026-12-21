/** @jsxImportSource hono/jsx */

/**
 * The Access page (app standard, "Pages"), for master sessions only: issued
 * keys with their status, creating, revoking and deleting inactive keys, and
 * the open sessions. A new key is shown once, in the response to the form that
 * created it, as text, as a sign-in link and as a QR code of that link.
 */

import { encode } from "uqr"

import type { KeyRow, SessionRow } from "../store.ts"
import { formatInstant, Layout, type Rendered } from "./layout.tsx"

export const EXPIRY_CHOICES: readonly {
  readonly value: string
  readonly label: string
  readonly days: number | null
}[] = [
  { value: "never", label: "Never", days: null },
  { value: "7", label: "In 7 days", days: 7 },
  { value: "30", label: "In 30 days", days: 30 },
  { value: "90", label: "In 90 days", days: 90 },
  { value: "365", label: "In a year", days: 365 },
]

export interface NewKeyShown {
  readonly name: string
  readonly key: string
  /** The sign-in link, or null for a Bearer-only key, which cannot sign a browser in. */
  readonly link: string | null
}

export interface AccessPageProps {
  /** The app's name as its pages show it. */
  readonly app: string
  /** The app's own scopes, with their rules as text, offered beside `read` and `write`. */
  readonly scopes: readonly { readonly name: string; readonly rules: string }[]
  readonly keys: readonly KeyRow[]
  readonly sessions: readonly SessionRow[]
  /** The keys and sessions from an earlier master key, which "Delete inactive" deletes. */
  readonly inactive: { readonly keys: number; readonly sessions: number }
  /** The session viewing the page, so it can be marked. */
  readonly currentSessionId: string | null
  readonly created?: NewKeyShown
  readonly problem?: string
}

/** "2 keys and 1 session were", "1 key was": what an earlier master key left. */
function inactiveText({ keys, sessions }: AccessPageProps["inactive"]): string {
  const parts = [
    ...(keys > 0 ? [`${keys} ${keys === 1 ? "key" : "keys"}`] : []),
    ...(sessions > 0 ? [`${sessions} ${sessions === 1 ? "session" : "sessions"}`] : []),
  ]
  return `${parts.join(" and ")} ${keys + sessions === 1 ? "was" : "were"}`
}

export function AccessPage(props: AccessPageProps): Rendered {
  const inactive = props.inactive.keys + props.inactive.sessions
  return (
    <Layout app={props.app} title="Access">
      <header>
        <h1>Access</h1>
        <nav>
          <a href="/">Open the app</a>
          <form class="inline" method="post" action="/logout">
            <button class="quiet" type="submit">
              Sign out
            </button>
          </form>
        </nav>
      </header>

      {props.created ? <IssuedKey {...props.created} /> : null}

      <h2>Create a key</h2>
      <form class="row panel" method="post" action="/access/keys">
        <label>
          Name
          <input name="name" required maxlength={64} placeholder="phone, laptop, claude-code" />
        </label>
        <label>
          Scope
          <select name="scope">
            <option value="read">read: look, change nothing</option>
            <option value="write">write: everything but keys</option>
            {props.scopes.map((scope) => (
              <option key={scope.name} value={scope.name}>
                {`${scope.name}: ${scope.rules}, Bearer only`}
              </option>
            ))}
          </select>
        </label>
        <label>
          Expires
          <select name="expires">
            {EXPIRY_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Create key</button>
      </form>
      {props.problem ? (
        <p class="error" role="alert" style="margin-top: 0.5rem">
          {props.problem}
        </p>
      ) : null}

      <h2>Keys</h2>
      {props.keys.length === 0 ? (
        <p class="muted">No keys yet.</p>
      ) : (
        <div class="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Prefix</th>
                <th>Scope</th>
                <th>Created</th>
                <th>Last used</th>
                <th>Expires</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {props.keys.map((key) => (
                <tr key={key.id} data-key-id={key.id}>
                  <td>{key.name}</td>
                  <td>
                    <code>{key.prefix}…</code>
                  </td>
                  <td>{key.scope}</td>
                  <td>{formatInstant(key.createdAt)}</td>
                  <td>{formatInstant(key.lastUsedAt)}</td>
                  <td>{key.expiresAt === null ? "never" : formatInstant(key.expiresAt)}</td>
                  <td class={`status-${key.status}`}>{key.status}</td>
                  <td>
                    {key.status === "active" ||
                    key.status === "expired" ||
                    key.status === "disabled" ? (
                      <form class="inline" method="post" action={`/access/keys/${key.id}/revoke`}>
                        <button class="danger" type="submit">
                          Revoke
                        </button>
                      </form>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {inactive > 0 ? (
        <form
          class="row"
          method="post"
          action="/access/inactive/delete"
          style="margin-top: 0.75rem"
        >
          <p class="muted">{inactiveText(props.inactive)} made under an earlier master key.</p>
          <button class="danger" type="submit">
            Delete inactive
          </button>
        </form>
      ) : null}

      <h2>Sessions</h2>
      {props.sessions.length === 0 ? (
        <p class="muted">No open sessions.</p>
      ) : (
        <div class="table">
          <table>
            <thead>
              <tr>
                <th>Opened with</th>
                <th>Browser</th>
                <th>Signed in</th>
                <th>Last seen</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {props.sessions.map((session) => (
                <tr key={session.id} data-session-id={session.id}>
                  <td>
                    {session.name}
                    {session.id === props.currentSessionId ? (
                      <span class="muted"> (this one)</span>
                    ) : null}
                  </td>
                  <td class="muted">{session.userAgent || "unknown"}</td>
                  <td>{formatInstant(session.createdAt)}</td>
                  <td>{formatInstant(session.lastSeenAt)}</td>
                  <td>{formatInstant(session.expiresAt)}</td>
                  <td>
                    <form
                      class="inline"
                      method="post"
                      action={`/access/sessions/${session.id}/end`}
                    >
                      <button class="danger" type="submit">
                        End
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Layout>
  )
}

function IssuedKey(props: NewKeyShown) {
  return (
    <section class="panel issued" aria-labelledby="issued-title">
      <div>
        <h2 id="issued-title" style="margin-top: 0">
          Key “{props.name}” created
        </h2>
        <p>Copy it now. It is not shown again.</p>
        <label>
          Key
          <input class="secret" id="issued-key" readonly value={props.key} />
        </label>
        {props.link === null ? (
          <p class="muted" style="margin-top: 0.75rem">
            Its scope is Bearer only: use the key as <code>Authorization: Bearer</code>. It cannot
            sign a browser in.
          </p>
        ) : (
          <>
            <label style="margin-top: 0.75rem">
              Sign-in link
              <input class="secret" id="issued-link" readonly value={props.link} />
            </label>
            <p class="muted" style="margin-top: 0.75rem">
              Opening the link signs that browser in with this key. Use the key as{" "}
              <code>Authorization: Bearer</code> from scripts and MCP clients.
            </p>
          </>
        )}
      </div>
      {props.link === null ? null : <QrCode text={props.link} />}
    </section>
  )
}

/** The QR code of `text` as SVG, one unit per module. */
function QrCode(props: { text: string }) {
  const qr = encode(props.text, { ecc: "M", border: 2 })
  let path = ""
  qr.data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x},${y}h1v1h-1z`
    })
  })
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      shape-rendering="crispEdges"
      role="img"
      aria-label="QR code of the sign-in link"
    >
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  )
}
