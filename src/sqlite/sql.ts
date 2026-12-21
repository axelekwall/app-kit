/**
 * A tokenizer for SQLite's SQL, enough to split statements and compare their
 * text: it knows strings, quoted identifiers and comments, and nothing of the
 * grammar.
 */

export interface Token {
  /** `quoted` is an identifier in `"…"`, `` `…` `` or `[…]`; `string` a literal in `'…'`. */
  readonly kind: "word" | "quoted" | "string" | "number" | "symbol"
  readonly text: string
  /** Where the token starts and ends in the source. */
  readonly start: number
  readonly end: number
}

const WORD = /[A-Za-z0-9_$\u0080-￿]+/y

/** The tokens of `sql`, without whitespace and comments. */
export function tokenize(sql: string): Token[] {
  const tokens: Token[] = []
  const push = (kind: Token["kind"], start: number, end: number) =>
    tokens.push({ kind, text: sql.slice(start, end), start, end })
  for (let index = 0; index < sql.length;) {
    const char = sql[index] ?? ""
    const next = sql[index + 1] ?? ""
    if (/\s/.test(char)) {
      index++
    } else if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", index)
      index = end === -1 ? sql.length : end + 1
    } else if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2)
      index = end === -1 ? sql.length : end + 2
    } else if (char === "'" || char === '"' || char === "`" || char === "[") {
      const close = char === "[" ? "]" : char
      let end = index + 1
      for (;;) {
        const found = sql.indexOf(close, end)
        if (found === -1) {
          end = sql.length
          break
        }
        // A doubled quote continues the string or identifier; brackets have no escape.
        if (close !== "]" && sql[found + 1] === close) {
          end = found + 2
          continue
        }
        end = found + 1
        break
      }
      push(char === "'" ? "string" : "quoted", index, end)
      index = end
    } else if (/[A-Za-z_\u0080-￿]/.test(char)) {
      WORD.lastIndex = index
      const end = index + (WORD.exec(sql)?.[0].length ?? 1)
      push("word", index, end)
      index = end
    } else if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(next))) {
      const match = /^(?:0x[0-9A-Fa-f]+|[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)/.exec(
        sql.slice(index, index + 256),
      )
      const end = index + (match?.[0].length ?? 1)
      push("number", index, end)
      index = end
    } else {
      push("symbol", index, index + 1)
      index++
    }
  }
  return tokens
}

/** An identifier's name: a quoted one without its quotes, a word as it is. */
export function identifierName(token: Token): string {
  if (token.kind !== "quoted") return token.text
  const close = token.text.startsWith("[") ? "]" : (token.text[0] ?? "")
  const inner = token.text.slice(1, token.text.endsWith(close) ? -1 : undefined)
  return close === "]" ? inner : inner.replaceAll(`${close}${close}`, close)
}

/** A statement's tokens after a leading `WITH … AS (…)` clause, from the statement it prefixes. */
export function withoutCte(tokens: readonly Token[]): readonly Token[] {
  const word = (index: number) =>
    tokens[index]?.kind === "word" ? tokens[index].text.toUpperCase() : null
  /** The index after the closing parenthesis of the group that opens at `index`. */
  const afterGroup = (index: number): number => {
    let depth = 0
    for (let at = index; at < tokens.length; at++) {
      if (tokens[at]?.text === "(") depth++
      else if (tokens[at]?.text === ")" && --depth === 0) return at + 1
    }
    return tokens.length
  }
  if (word(0) !== "WITH") return tokens
  let at = word(1) === "RECURSIVE" ? 2 : 1
  for (;;) {
    // name [(columns)] AS [[NOT] MATERIALIZED] (select)
    at++
    if (tokens[at]?.text === "(") at = afterGroup(at)
    while (at < tokens.length && tokens[at]?.text !== "(") at++
    at = afterGroup(at)
    if (tokens[at]?.text !== ",") return tokens.slice(at)
    at++
  }
}
