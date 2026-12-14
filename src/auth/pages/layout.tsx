/** @jsxImportSource hono/jsx */

/**
 * The frame of the auth module's pages (app standard, "Pages"): server-rendered
 * with Hono JSX and a small stylesheet, independent of the SPA and its build.
 */

import type { Child } from "hono/jsx"
import type { HtmlEscapedString } from "hono/utils/html"

const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #fafaf9; --fg: #1c1917; --muted: #57534e; --line: #d6d3d1; --panel: #ffffff;
  --accent: #1d4ed8; --accent-fg: #ffffff; --danger: #b91c1c; --ok: #15803d;
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1c1917; --fg: #f5f5f4; --muted: #a8a29e; --line: #44403c; --panel: #292524;
    --accent: #60a5fa; --accent-fg: #0c0a09; --danger: #f87171; --ok: #4ade80;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); }
main { max-width: 64rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
main.narrow { max-width: 26rem; padding-top: 12vh; }
h1 { font-size: 1.4rem; margin: 0 0 1rem; }
h2 { font-size: 1.1rem; margin: 2rem 0 0.75rem; }
p { margin: 0 0 0.75rem; }
a { color: var(--accent); }
header { display: flex; flex-wrap: wrap; gap: 0.75rem 1.5rem; align-items: baseline; justify-content: space-between; margin-bottom: 1rem; }
header nav { display: flex; gap: 1rem; align-items: baseline; }
.muted { color: var(--muted); }
.error { color: var(--danger); }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 1rem; }
form.stack { display: grid; gap: 0.75rem; }
form.row { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: end; }
form.inline { display: inline; margin: 0; }
label { display: grid; gap: 0.25rem; font-weight: 500; }
input, select { font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 0.45rem 0.6rem; min-width: 0; }
input.secret { font-family: ui-monospace, "SF Mono", Menlo, monospace; width: 100%; }
button { font: inherit; cursor: pointer; border-radius: 6px; padding: 0.45rem 0.9rem; border: 1px solid var(--accent); background: var(--accent); color: var(--accent-fg); }
button.quiet { background: transparent; color: var(--fg); border-color: var(--line); }
button.danger { background: transparent; color: var(--danger); border-color: var(--danger); }
table { width: 100%; border-collapse: collapse; font-size: 0.93rem; }
th, td { text-align: left; padding: 0.45rem 0.5rem; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-weight: 600; color: var(--muted); }
.table { overflow-x: auto; }
code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.9em; }
.status-active { color: var(--ok); }
.status-revoked, .status-expired { color: var(--danger); }
.status-inactive, .status-disabled { color: var(--muted); }
.issued { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr) auto; align-items: start; border-color: var(--accent); }
.issued svg { width: 12rem; height: 12rem; display: block; }
@media (max-width: 40rem) { .issued { grid-template-columns: 1fr; } }
`

/** What a page or component renders to. */
export type Rendered = HtmlEscapedString | Promise<HtmlEscapedString>

export interface LayoutProps {
  /** The app's name as its pages show it. */
  readonly app: string
  readonly title: string
  readonly narrow?: boolean
  readonly children: Child
}

export function Layout(props: LayoutProps): Rendered {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <title>{`${props.title} · ${props.app}`}</title>
        {/* A fixed stylesheet from this module, not input. */}
        <style dangerouslySetInnerHTML={{ __html: STYLES }} />
      </head>
      <body>
        <main class={props.narrow ? "narrow" : undefined}>{props.children}</main>
      </body>
    </html>
  )
}

/** A page as a complete HTML document. */
export async function renderPage(page: Child): Promise<string> {
  return `<!doctype html>${await (page as { toString(): string | Promise<string> }).toString()}`
}

/** `2026-10-21 12:00 UTC`, or a dash for no time. */
export function formatInstant(iso: string | null): string {
  if (iso === null) return "—"
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}
