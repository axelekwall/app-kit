/** @jsxImportSource hono/jsx */

/**
 * The sign-in page (app standard, "Pages"): one field for a key, plus the
 * `#key=` link. A link carries the key in the fragment, which never reaches a
 * server log; the script takes it out of the address bar first, then posts it
 * like the form would.
 */

import { Layout, type Rendered, renderPage } from "./layout.tsx"

const LINK_SCRIPT = `
(() => {
  const match = /^#key=([A-Za-z0-9_-]+)$/.exec(location.hash)
  if (match === null) return
  history.replaceState(null, "", location.pathname + location.search)
  const field = document.getElementById("key")
  field.value = match[1]
  field.form.submit()
})()
`

export interface SignInPageProps {
  /** The app's name as its pages show it. */
  readonly app: string
  readonly error?: string
  readonly signedInAs?: string | null
}

export function SignInPage(props: SignInPageProps): Rendered {
  return (
    <Layout app={props.app} title="Sign in" narrow>
      <h1>Sign in to {props.app}</h1>
      {props.signedInAs ? (
        <p class="muted">
          This browser is signed in as <strong>{props.signedInAs}</strong>. Signing in again
          replaces that session. <a href="/">Open the app</a>
        </p>
      ) : null}
      <form class="stack panel" method="post" action="/login">
        <label>
          Key
          <input
            id="key"
            class="secret"
            name="key"
            type="password"
            autocomplete="current-password"
            required
            autofocus
          />
        </label>
        {props.error ? (
          <p class="error" role="alert">
            {props.error}
          </p>
        ) : null}
        <button type="submit">Sign in</button>
      </form>
      <p class="muted" style="margin-top: 1rem">
        Use the master key, or a key issued on the Access page.
      </p>
      {/* A fixed script from this module, not input. */}
      <script dangerouslySetInnerHTML={{ __html: LINK_SCRIPT }} />
    </Layout>
  )
}

function ForbiddenPage(props: { app: string; name: string }) {
  return (
    <Layout app={props.app} title="Not allowed" narrow>
      <h1>Not allowed</h1>
      <p>
        This browser is signed in as <strong>{props.name}</strong>, and this page needs a session
        opened with the master key.
      </p>
      <p>
        <a href="/login">Sign in with another key</a> or <a href="/">open the app</a>.
      </p>
    </Layout>
  )
}

/** The refusal a signed-in browser gets on a page its key may not open. */
export function renderForbiddenPage(app: string, name: string): Promise<string> {
  return renderPage(<ForbiddenPage app={app} name={name} />)
}
