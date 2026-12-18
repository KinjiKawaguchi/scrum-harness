import type { Explanation } from '../agency-runtime/bindings/Explanation.js'
import type { Page } from '../agency-runtime/bindings/Page.js'
import type { Part } from '../agency-runtime/bindings/Part.js'
import { canonicalJson } from '../talk/canonical.ts'
import { judged } from '../talk/text-rule.ts'

/**
 * The typed explanation of a request (`Request.explanation`, "Rich requests" in Agency's protocol): a summary, the background a reader with no context needs,
 * and parts from a closed catalog that the apps draw themselves. It is plain data (text, booleans, whole numbers), so its canonical JSON is the same
 * everywhere. Where a request is filed the rule is strict: a request whose explanation does not fit is refused, with the reason, and nothing is kept.
 * What is kept is what was read: a member that no type has is refused, and null counts as absent. The page of a `mock` part and the `html` of the explanation's
 * `page` are the texts that are not counted in the whole explanation (they are the author's, drawn only in a client's sandbox), so each has its own limit.
 */

export const EXPLANATION_LIMITS = {
  summary: 300, background: 1000, terms: 20, term: 80, meaning: 300, parts: 20, title: 100, text: 2000, caution: 1000, source: 300,
  deltaRows: 12, deltaLabel: 100, deltaValue: 60, tableColumns: 6, tableRows: 30, tableCell: 120, barsItems: 20, barsLabel: 60, barsUnit: 12, barsDecimals: 3,
  checklistItems: 30, checklistText: 200, whole: 30_000, mocks: 2, mockHtml: 60_000, mockFallback: 1000, pageHtml: 200_000, pageFallback: 2000,
} as const

const U32_MAX = 4_294_967_295
type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string }
type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)
const fail = (message: string): { readonly ok: false; readonly message: string } => ({ ok: false, message })
const absent = (value: unknown): boolean => value === undefined || value === null

/**
 * A string within `limit` characters, with no hidden character; a paragraph may also hold line feeds, and a page (`allowed`) the characters it names. The
 * characters are judged as the text rule judges them, so a subdivision flag it keeps (England, Scotland, Wales) passes whole, as the node takes it.
 */
function text(what: string, value: unknown, limit: number, isParagraph = false, allowed = isParagraph ? '\n' : ''): string | { readonly error: string } {
  if (typeof value !== 'string') return { error: `${what} must be text` }
  if (!value.isWellFormed()) return { error: `${what} holds a control or hidden character` }
  if ([...value].length > limit) return { error: `${what} is longer than ${limit} characters` }
  const holdsHidden = judged(value).some(({ character, isHidden }) => isHidden && !allowed.includes(character))
  return holdsHidden ? { error: `${what} holds a control or hidden character` } : value
}

/** A member that no type has is refused, so a typo in an optional member is never kept as if it were absent. */
function unknownMember(what: string, object: Obj, known: readonly string[]): { readonly error: string } | null {
  const stray = Object.keys(object).find((key) => !known.includes(key))
  return stray === undefined ? null : { error: `${what} has a member that no type has: ${JSON.stringify(stray.slice(0, 40))}` }
}

const isError = (value: unknown): value is { readonly error: string } => isObj(value) && typeof value.error === 'string'

/** The members of `object` that are lists of at most `limit` entries. */
function list(what: string, value: unknown, limit: number): readonly unknown[] | { readonly error: string } {
  if (!Array.isArray(value)) return { error: `${what} must be a list` }
  return value.length > limit ? { error: `${what} has more than ${limit} entries` } : value
}

function whole(what: string, value: unknown, min: number, max: number): number | { readonly error: string } {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : { error: `${what} must be a whole number from ${min} to ${max}` }
}

/** A part's optional title. */
function titleOf(part: Obj): { readonly title?: string } | { readonly error: string } {
  if (absent(part.title)) return {}
  const title = text("a part's title", part.title, EXPLANATION_LIMITS.title)
  return isError(title) ? title : { title }
}

/** Reads each entry of a list with `read`, and stops at the first that does not fit. */
function each<T>(entries: readonly unknown[], read: (entry: unknown) => T | { readonly error: string }): readonly T[] | { readonly error: string } {
  const items: T[] = []
  for (const entry of entries) {
    const item = read(entry)
    if (isError(item)) return item
    items.push(item)
  }
  return items
}

const L = EXPLANATION_LIMITS

function readDelta(part: Obj, title: object): Part | { readonly error: string } {
  const rows = list("a delta part's rows", part.rows, L.deltaRows)
  if (isError(rows)) return rows
  const read = each(rows, (row) => {
    if (!isObj(row)) return { error: 'a delta row must be an object' }
    const stray = unknownMember('a delta row', row, ['label', 'from', 'to', 'effect'])
    if (stray !== null) return stray
    const label = text("a delta row's label", row.label, L.deltaLabel)
    const from = text("a delta row's from", row.from, L.deltaValue)
    const to = text("a delta row's to", row.to, L.deltaValue)
    const bad = [label, from, to].find(isError)
    if (bad !== undefined) return bad
    if (!absent(row.effect) && row.effect !== 'better' && row.effect !== 'worse') return { error: "a delta row's effect must be better or worse" }
    return { label: label as string, from: from as string, to: to as string, ...(absent(row.effect) ? {} : { effect: row.effect as 'better' | 'worse' }) }
  })
  return isError(read) ? read : { type: 'delta', ...title, rows: [...read] }
}

function readTable(part: Obj, title: object): Part | { readonly error: string } {
  const columns = list("a table's columns", part.columns, L.tableColumns)
  const rows = list("a table's rows", part.rows, L.tableRows)
  if (isError(columns)) return columns
  if (isError(rows)) return rows
  if (columns.length === 0) return { error: 'a table has no column' }
  const cell = (value: unknown) => text("a table's cell", value, L.tableCell)
  const readColumns = each(columns, cell)
  if (isError(readColumns)) return readColumns
  const readRows = each(rows, (row) => {
    if (!Array.isArray(row) || row.length !== columns.length) return { error: "a table's row has as many cells as the table has columns" }
    const cells = each(row, cell)
    return isError(cells) ? cells : [...cells]
  })
  if (isError(readRows)) return readRows
  let recommended: number | undefined
  if (!absent(part.recommended)) {
    const index = whole("a table's recommended column", part.recommended, 1, columns.length - 1)
    if (isError(index)) return { error: "a table's recommended column is not one of its option columns" }
    recommended = index
  }
  return { type: 'table', ...title, columns: [...readColumns], rows: readRows.map((row) => [...row]), ...(recommended === undefined ? {} : { recommended }) }
}

function readBars(part: Obj, title: object): Part | { readonly error: string } {
  const items = list("a bars part's items", part.items, L.barsItems)
  if (isError(items)) return items
  const read = each(items, (item) => {
    if (!isObj(item)) return { error: 'a bars item must be an object' }
    const stray = unknownMember('a bars item', item, ['label', 'value'])
    if (stray !== null) return stray
    const label = text("a bars item's label", item.label, L.barsLabel)
    const value = whole("a bars item's value", item.value, 0, U32_MAX)
    return isError(label) ? label : isError(value) ? value : { label, value }
  })
  if (isError(read)) return read
  const decimals = absent(part.decimals) ? undefined : whole("a bars part's decimals", part.decimals, 0, L.barsDecimals)
  const max = absent(part.max) ? undefined : whole("a bars part's max", part.max, 1, U32_MAX)
  const unit = absent(part.unit) ? undefined : text("a bars part's unit", part.unit, L.barsUnit)
  const bad = [decimals, max, unit].find(isError)
  if (bad !== undefined) return bad as { readonly error: string }
  return { type: 'bars', ...title, items: [...read], ...(decimals === undefined ? {} : { decimals: decimals as number }), ...(max === undefined ? {} : { max: max as number }), ...(unit === undefined ? {} : { unit: unit as string }) }
}

function readChecklist(part: Obj, title: object): Part | { readonly error: string } {
  const items = list("a checklist's items", part.items, L.checklistItems)
  if (isError(items)) return items
  const read = each(items, (item) => {
    if (!isObj(item)) return { error: 'a checklist item must be an object' }
    const stray = unknownMember('a checklist item', item, ['text', 'done'])
    if (stray !== null) return stray
    const words = text('a checklist item', item.text, L.checklistText)
    if (isError(words)) return words
    return typeof item.done === 'boolean' ? { text: words, done: item.done } : { error: "a checklist item's done must be true or false" }
  })
  return isError(read) ? read : { type: 'checklist', ...title, items: [...read] }
}

/** A mock: a whole static page, a title and a fallback that says in words what it shows. None of them is empty, and the page may hold line feeds and tabs. */
function readMock(part: Obj): Part | { readonly error: string } {
  const title = text("a mock part's title", part.title, L.title)
  const html = text("a mock part's html", part.html, L.mockHtml, true, '\n\t')
  const fallback = text("a mock part's fallback", part.fallback, L.mockFallback, true)
  const bad = [title, html, fallback].find(isError)
  if (bad !== undefined) return bad as { readonly error: string }
  if ([title, html, fallback].some((value) => (value as string).trim() === '')) return { error: 'a mock part has an empty title, html or fallback' }
  return { type: 'mock', title: title as string, html: html as string, fallback: fallback as string }
}

/**
 * The explanation's page ("Request pages" in Agency's protocol), read as the node reads it where a request is filed: `html` not empty (white space alone is
 * empty), at most 200,000 characters, with newlines, tabs and carriage returns as its only control characters; `fallback` not empty, at most 2,000 characters,
 * with newlines as its only control character. The node never reads the page's markup, and neither does this.
 */
function readPage(raw: unknown): Page | { readonly error: string } {
  if (!isObj(raw)) return { error: 'the page must be an object' }
  const stray = unknownMember('the page', raw, ['html', 'fallback'])
  if (stray !== null) return stray
  if (typeof raw.html === 'string' && raw.html.trim() === '') return { error: "a request's page is empty" }
  const html = text("a request's page", raw.html, L.pageHtml, true, '\n\t\r')
  if (isError(html)) return html
  if (typeof raw.fallback === 'string' && raw.fallback.trim() === '') return { error: "a page's fallback is empty" }
  const fallback = text("a page's fallback", raw.fallback, L.pageFallback, true)
  return isError(fallback) ? fallback : { html, fallback }
}

const PART_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  text: ['type', 'title', 'text'],
  delta: ['type', 'title', 'rows'],
  table: ['type', 'title', 'columns', 'rows', 'recommended'],
  bars: ['type', 'title', 'items', 'decimals', 'max', 'unit'],
  checklist: ['type', 'title', 'items'],
  caution: ['type', 'text'],
  source: ['type', 'text'],
  mock: ['type', 'title', 'html', 'fallback'],
}

function readPart(raw: unknown): Part | { readonly error: string } {
  if (!isObj(raw)) return { error: 'a part must be an object' }
  const known = typeof raw.type === 'string' ? PART_MEMBERS[raw.type] : undefined
  const stray = known === undefined ? null : unknownMember('a part', raw, known)
  if (stray !== null) return stray
  if (raw.type === 'mock') return readMock(raw)
  const title = titleOf(raw)
  if (isError(title)) return title
  switch (raw.type) {
    case 'text': {
      const words = text('a text part', raw.text, L.text, true)
      return isError(words) ? words : { type: 'text', ...title, text: words }
    }
    case 'delta':
      return readDelta(raw, title)
    case 'table':
      return readTable(raw, title)
    case 'bars':
      return readBars(raw, title)
    case 'checklist':
      return readChecklist(raw, title)
    case 'caution': {
      const words = text('a caution part', raw.text, L.caution, true)
      return isError(words) ? words : { type: 'caution', text: words }
    }
    case 'source': {
      const words = text('a source part', raw.text, L.source)
      return isError(words) ? words : { type: 'source', text: words }
    }
    default:
      return { error: typeof raw.type === 'string' ? `a part of the type ${JSON.stringify(raw.type.slice(0, 40))} is not one of text, delta, table, bars, checklist, caution, source, mock` : 'a part has no type' }
  }
}

function readBackground(raw: unknown): Explanation['background'] | { readonly error: string } {
  if (!isObj(raw)) return { error: 'the background must be an object' }
  const stray = unknownMember('the background', raw, ['about', 'whyNow', 'ifNobodyDecides', 'terms'])
  if (stray !== null) return stray
  const about = text("the background's about", raw.about, L.background, true)
  const whyNow = text("the background's whyNow", raw.whyNow, L.background, true)
  const ifNobodyDecides = text("the background's ifNobodyDecides", raw.ifNobodyDecides, L.background, true)
  const bad = [about, whyNow, ifNobodyDecides].find(isError)
  if (bad !== undefined) return bad as { readonly error: string }
  if (absent(raw.terms)) return { about: about as string, whyNow: whyNow as string, ifNobodyDecides: ifNobodyDecides as string }
  const terms = list("the background's terms", raw.terms, L.terms)
  if (isError(terms)) return terms
  const read = each(terms, (term) => {
    if (!isObj(term)) return { error: 'a term must be an object' }
    const stray = unknownMember('a term', term, ['term', 'meaning'])
    if (stray !== null) return stray
    const name = text('a term', term.term, L.term)
    const meaning = text("a term's meaning", term.meaning, L.meaning)
    return isError(name) ? name : isError(meaning) ? meaning : { term: name, meaning }
  })
  return isError(read) ? read : { about: about as string, whyNow: whyNow as string, ifNobodyDecides: ifNobodyDecides as string, terms: [...read] }
}

/** Reads an explanation as it is filed: what does not fit is refused with the reason. Returns the explanation as it is kept. */
export function parseExplanation(raw: unknown): Parsed<Explanation> {
  if (!isObj(raw)) return fail('the explanation must be an object')
  const stray = unknownMember('the explanation', raw, ['summary', 'background', 'parts', 'page'])
  if (stray !== null) return fail(stray.error)
  const summary = text('the summary', raw.summary, L.summary)
  if (isError(summary)) return fail(summary.error)
  const background = readBackground(raw.background)
  if (isError(background)) return fail(background.error)
  const parts = list("an explanation's parts", raw.parts, L.parts)
  if (isError(parts)) return fail(parts.error)
  const readParts = each(parts, readPart)
  if (isError(readParts)) return fail(readParts.error)
  if (readParts.filter((part) => part.type === 'mock').length > L.mocks) return fail(`an explanation has more than ${L.mocks} mock parts`)
  const page = absent(raw.page) ? undefined : readPage(raw.page)
  if (isError(page)) return fail(page.error)
  const explanation: Explanation = { summary, background, parts: [...readParts], ...(page === undefined ? {} : { page }) }
  const withoutPages: Explanation = {
    ...explanation,
    parts: explanation.parts.map((part) => (part.type === 'mock' ? { ...part, html: '' } : part)),
    ...(page === undefined ? {} : { page: { ...page, html: '' } }),
  }
  return [...canonicalJson(withoutPages)].length > L.whole ? fail(`an explanation is longer than ${L.whole} characters`) : { ok: true, value: explanation }
}

/** Whether a kept explanation still fits (a file edited by hand may not). */
export const isExplanation = (value: unknown): value is Explanation => parseExplanation(value).ok

/**
 * The text that stands for the explanation where a reader knows no parts: the summary, then the fallback of its page, then the three texts of the background
 * that are not empty, then the text of each `caution` part, then the fallback of each `mock` part, then each term as `term: meaning`, one to a line. It stops before the piece that would pass `limit` characters, so the summary
 * is always there.
 */
export function plainTextOf(explanation: Explanation, limit: number): string {
  const { background } = explanation
  const pieces = [
    explanation.summary,
    ...(explanation.page === undefined ? [] : [explanation.page.fallback]),
    background.about,
    background.whyNow,
    background.ifNobodyDecides,
    ...explanation.parts.flatMap((part) => (part.type === 'caution' ? [part.text] : [])),
    ...explanation.parts.flatMap((part) => (part.type === 'mock' ? [part.fallback] : [])),
    ...(background.terms ?? []).map((term) => `${term.term}: ${term.meaning}`),
  ].filter((piece) => piece !== '')
  let result = ''
  let count = 0
  for (const piece of pieces) {
    const size = [...piece].length + (result === '' ? 0 : 1)
    if (count + size > limit) break
    result = result === '' ? piece : `${result}\n${piece}`
    count += size
  }
  return result
}

/** Why `context` does not go with the explanation, or null: it begins with the summary, once the white space before each is left out. */
export const contextProblem = (explanation: Explanation, context: string): string | null =>
  context.trimStart().startsWith(explanation.summary.trimStart()) ? null : "the request's context does not begin with the summary of its explanation"
