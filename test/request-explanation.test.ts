import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { storedRequestOf } from '../src/agency-runtime/requests.ts'
import { requestCommand } from '../src/requests/command.ts'
import { contextProblem, parseExplanation, plainTextOf } from '../src/requests/explanation.ts'
import { parseNewRequest } from '../src/requests/model.ts'
import { readRequest, readRequests, writeRequest } from '../src/requests/store.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

const background = { about: 'The web client epic holds the release.', whyNow: 'The forecast says it ends four days late.', ifNobodyDecides: 'The release moves with it.' }
/** An explanation with one part of each type. */
const full = () => ({
  summary: 'Decide whether a second frontend agent works on the web client for two weeks.',
  background: { ...background, terms: [{ term: 'forecast', meaning: 'The date the numbers say the epic is done.' }] },
  parts: [
    { type: 'text', title: 'Cost', text: 'One more agent costs usage.\nIt needs a day to read the code.' },
    { type: 'delta', title: 'If added', rows: [{ label: 'Epic done', from: 'Dec 1', to: 'Nov 27', effect: 'better' }, { label: 'Usage', from: '70%', to: '85%', effect: 'worse' }, { label: 'Pull requests', from: '4', to: '6' }] },
    { type: 'table', columns: ['', 'Approve', 'Decline'], rows: [['Epic', 'Nov 27', 'Dec 1'], ['Usage', '85%', '70%']], recommended: 1 },
    { type: 'bars', items: [{ label: 'Now', value: 74 }, { label: 'Then', value: 91 }], decimals: 1, max: 100, unit: '%' },
    { type: 'checklist', items: [{ text: 'Brief written', done: true }, { text: 'Account ready', done: false }] },
    { type: 'caution', text: 'The new agent needs a day before it helps.' },
    { type: 'source', text: 'The weekly report of the board.' },
    { type: 'mock', title: 'The new layout', html: '<!doctype html>\n<style>p { color: red }</style>\n<p>\tHello</p>', fallback: 'A page with one red line that says hello.' },
  ],
})
const withParts = (...parts: unknown[]) => ({ summary: 'S.', background, parts })
const ok = (value: unknown) => assert.equal(parseExplanation(value).ok, true, JSON.stringify(parseExplanation(value)).slice(0, 200))
const refused = (value: unknown, pattern?: RegExp) => {
  const parsed = parseExplanation(value)
  assert.equal(parsed.ok, false, JSON.stringify(value).slice(0, 120))
  if (pattern !== undefined && !parsed.ok) assert.match(parsed.message, pattern)
}
const x = (count: number): string => 'x'.repeat(count)

describe('an explanation as it is filed', () => {
  it('takes one of each part, and keeps it as it was written', () => {
    const parsed = parseExplanation(full())
    assert.deepEqual(parsed.ok && parsed.value, full())
  })

  it('takes the smallest one: an empty summary and background, no terms and no parts', () => {
    ok({ summary: '', background: { about: '', whyNow: '', ifNobodyDecides: '' }, parts: [] })
  })

  it('reads null as absent, for an optional member', () => {
    const parsed = parseExplanation({ ...full(), background: { ...full().background, terms: null }, parts: [{ type: 'text', title: null, text: 'T.' }] })
    assert.deepEqual(parsed.ok && parsed.value, { summary: full().summary, background: { ...background }, parts: [{ type: 'text', text: 'T.' }] })
  })

  it('refuses a member that no type has, at every level, and says which; a typo in an optional member is not an absent one', () => {
    const stray = /a member that no type has: "extra"/
    refused({ ...full(), extra: 1 }, stray)
    refused({ ...full(), background: { ...full().background, extra: 2 } }, stray)
    refused({ ...full(), background: { ...full().background, terms: [{ term: 't', meaning: 'm', extra: 1 }] } }, stray)
    refused({ ...full(), background: { ...full().background, terms: [], term: [] } }, /"term"/)
    refused(withParts({ type: 'text', text: 'T.', extra: 3 }), stray)
    refused(withParts({ type: 'text', titel: 'Typo', text: 'T.' }), /"titel"/)
    refused(withParts({ type: 'caution', text: 'Care.', title: 'No title here' }), /"title"/)
    refused(withParts({ type: 'source', text: 'S.', extra: 1 }), stray)
    refused(withParts({ type: 'delta', rows: [{ label: 'a', from: '1', to: '2', extra: 1 }] }), stray)
    refused(withParts({ type: 'table', columns: ['a'], rows: [], extra: 1 }), stray)
    refused(withParts({ type: 'bars', items: [{ label: 'a', value: 1, extra: 1 }] }), stray)
    refused(withParts({ type: 'bars', items: [], decimal: 1 }), /"decimal"/)
    refused(withParts({ type: 'checklist', items: [{ text: 'a', done: true, extra: 1 }] }), stray)
  })

  it('refuses what is not an explanation: not an object, a member of the wrong type, one that is missing', () => {
    for (const value of [null, 'text', [], 5, { summary: 1, background, parts: [] }, { background, parts: [] }, { summary: 'S.', parts: [] }, { summary: 'S.', background }, { summary: 'S.', background, parts: {} },
      { summary: 'S.', background: { about: 'a', whyNow: 'b' }, parts: [] }, { summary: 'S.', background: { ...background, about: 3 }, parts: [] }, { summary: 'S.', background: 'text', parts: [] }]) refused(value)
  })

  it('refuses a part of a type that is not in the catalog, and a part with no type, and says which', () => {
    refused(withParts({ type: 'tabel', columns: ['a'], rows: [] }), /"tabel" is not one of text, delta, table/)
    refused(withParts({ text: 'No type.' }), /no type/)
    refused(withParts('text'), /part must be an object/)
    refused(withParts({ type: 'image', text: 'x' }))
  })

  it('refuses a number that is not a whole number in its range, and a boolean or a word that is not one', () => {
    const bars = (extra: object, value: unknown = 1) => withParts({ type: 'bars', items: [{ label: 'a', value }], ...extra })
    ok(bars({}, 4_294_967_295))
    for (const value of [1.5, -1, 4_294_967_296, '3', null, Number.NaN]) refused(bars({}, value), /value/)
    ok(bars({ decimals: 0 }))
    ok(bars({ decimals: 3 }))
    for (const decimals of [4, -1, 1.5, '1']) refused(bars({ decimals }))
    ok(bars({ max: 1 }))
    for (const max of [0, -3, 2.5, 4_294_967_296]) refused(bars({ max }))
    refused(withParts({ type: 'checklist', items: [{ text: 'a', done: 'yes' }] }))
    refused(withParts({ type: 'checklist', items: [{ text: 'a' }] }))
    refused(withParts({ type: 'delta', rows: [{ label: 'a', from: '1', to: '2', effect: 'neutral' }] }), /effect/)
  })

  it('takes a table whose rows are as wide as its columns, and whose recommended column is one of the options', () => {
    const table = (extra: object) => withParts({ type: 'table', columns: ['', 'A', 'B'], rows: [['r', '1', '2']], ...extra })
    ok(table({}))
    ok(table({ recommended: 1 }))
    ok(table({ recommended: 2 }))
    for (const recommended of [0, 3, -1, 1.5]) refused(table({ recommended }), /recommended/)
    refused(table({ rows: [['r', '1']] }), /as many cells/)
    refused(table({ rows: [['r', '1', '2', '3']] }), /as many cells/)
    refused(table({ columns: [], rows: [] }), /no column/)
    refused(withParts({ type: 'table', columns: ['a'], rows: [[1]] }))
  })

  describe('the limits, in characters (an emoji is one)', () => {
    const limit = (what: string, atLimit: unknown, over: unknown) => it(`${what}: the limit is taken, one more is refused`, () => {
      ok(atLimit)
      refused(over)
    })
    limit('the summary (300)', { ...withParts(), summary: x(300) }, { ...withParts(), summary: x(301) })
    limit('a text of the background (1,000)', { summary: '', background: { ...background, about: x(1000) }, parts: [] }, { summary: '', background: { ...background, ifNobodyDecides: x(1001) }, parts: [] })
    limit('the terms (20)', { summary: '', background: { ...background, terms: Array.from({ length: 20 }, () => ({ term: 't', meaning: 'm' })) }, parts: [] }, { summary: '', background: { ...background, terms: Array.from({ length: 21 }, () => ({ term: 't', meaning: 'm' })) }, parts: [] })
    limit('a term (80)', { summary: '', background: { ...background, terms: [{ term: x(80), meaning: 'm' }] }, parts: [] }, { summary: '', background: { ...background, terms: [{ term: x(81), meaning: 'm' }] }, parts: [] })
    limit('a meaning (300)', { summary: '', background: { ...background, terms: [{ term: 't', meaning: x(300) }] }, parts: [] }, { summary: '', background: { ...background, terms: [{ term: 't', meaning: x(301) }] }, parts: [] })
    limit('the parts (20)', withParts(...Array.from({ length: 20 }, () => ({ type: 'caution', text: 'c' }))), withParts(...Array.from({ length: 21 }, () => ({ type: 'caution', text: 'c' }))))
    limit('a title (100)', withParts({ type: 'text', title: x(100), text: 't' }), withParts({ type: 'text', title: x(101), text: 't' }))
    limit('a text part (2,000)', withParts({ type: 'text', text: x(2000) }), withParts({ type: 'text', text: x(2001) }))
    limit('a caution (1,000)', withParts({ type: 'caution', text: x(1000) }), withParts({ type: 'caution', text: x(1001) }))
    limit('a source (300)', withParts({ type: 'source', text: x(300) }), withParts({ type: 'source', text: x(301) }))
    limit('the rows of a delta (12)', withParts({ type: 'delta', rows: Array.from({ length: 12 }, () => ({ label: 'l', from: '1', to: '2' })) }), withParts({ type: 'delta', rows: Array.from({ length: 13 }, () => ({ label: 'l', from: '1', to: '2' })) }))
    limit('a delta label (100)', withParts({ type: 'delta', rows: [{ label: x(100), from: '1', to: '2' }] }), withParts({ type: 'delta', rows: [{ label: x(101), from: '1', to: '2' }] }))
    limit('a delta from (60)', withParts({ type: 'delta', rows: [{ label: 'l', from: x(60), to: '2' }] }), withParts({ type: 'delta', rows: [{ label: 'l', from: x(61), to: '2' }] }))
    limit('a delta to (60)', withParts({ type: 'delta', rows: [{ label: 'l', from: '1', to: x(60) }] }), withParts({ type: 'delta', rows: [{ label: 'l', from: '1', to: x(61) }] }))
    limit('the columns of a table (6)', withParts({ type: 'table', columns: Array.from({ length: 6 }, () => 'c'), rows: [] }), withParts({ type: 'table', columns: Array.from({ length: 7 }, () => 'c'), rows: [] }))
    limit('the rows of a table (30)', withParts({ type: 'table', columns: ['c'], rows: Array.from({ length: 30 }, () => ['r']) }), withParts({ type: 'table', columns: ['c'], rows: Array.from({ length: 31 }, () => ['r']) }))
    limit('a table cell (120)', withParts({ type: 'table', columns: [x(120)], rows: [[x(120)]] }), withParts({ type: 'table', columns: ['c'], rows: [[x(121)]] }))
    limit('the items of bars (20)', withParts({ type: 'bars', items: Array.from({ length: 20 }, () => ({ label: 'l', value: 1 })) }), withParts({ type: 'bars', items: Array.from({ length: 21 }, () => ({ label: 'l', value: 1 })) }))
    limit('a bars label (60)', withParts({ type: 'bars', items: [{ label: x(60), value: 1 }] }), withParts({ type: 'bars', items: [{ label: x(61), value: 1 }] }))
    limit('a bars unit (12)', withParts({ type: 'bars', items: [], unit: x(12) }), withParts({ type: 'bars', items: [], unit: x(13) }))
    limit('the items of a checklist (30)', withParts({ type: 'checklist', items: Array.from({ length: 30 }, () => ({ text: 't', done: true })) }), withParts({ type: 'checklist', items: Array.from({ length: 31 }, () => ({ text: 't', done: true })) }))
    limit('a checklist item (200)', withParts({ type: 'checklist', items: [{ text: x(200), done: false }] }), withParts({ type: 'checklist', items: [{ text: x(201), done: false }] }))
    limit('a character that is an emoji counts as one', withParts({ type: 'source', text: '\u{1F600}'.repeat(300) }), withParts({ type: 'source', text: '\u{1F600}'.repeat(301) }))

    it('the whole explanation (30,000 characters of canonical JSON): within it each part is within its limit, and the sum is not', () => {
      const text = { type: 'text', text: x(2000) }
      const small = withParts(...Array.from({ length: 14 }, () => text))
      assert.equal(canonicalJson(small).length < 30_000, true)
      ok(small)
      refused(withParts(...Array.from({ length: 16 }, () => text)), /longer than 30000/)
    })
  })

  describe('the characters that are allowed', () => {
    const paragraphs: readonly [string, (text: string) => unknown][] = [
      ['the about of the background', (text) => ({ summary: 'S.', background: { ...background, about: text }, parts: [] })],
      ['the whyNow of the background', (text) => ({ summary: 'S.', background: { ...background, whyNow: text }, parts: [] })],
      ['the ifNobodyDecides of the background', (text) => ({ summary: 'S.', background: { ...background, ifNobodyDecides: text }, parts: [] })],
      ['a text part', (text) => withParts({ type: 'text', text })],
      ['a caution part', (text) => withParts({ type: 'caution', text })],
    ]
    const lines: readonly [string, (text: string) => unknown][] = [
      ['the summary', (text) => ({ ...withParts(), summary: text })],
      ['a term', (text) => ({ summary: 'S.', background: { ...background, terms: [{ term: text, meaning: 'm' }] }, parts: [] })],
      ['a meaning', (text) => ({ summary: 'S.', background: { ...background, terms: [{ term: 't', meaning: text }] }, parts: [] })],
      ['a title', (text) => withParts({ type: 'text', title: text, text: 't' })],
      ['a source part', (text) => withParts({ type: 'source', text })],
      ['a delta label', (text) => withParts({ type: 'delta', rows: [{ label: text, from: '1', to: '2' }] })],
      ['a delta from', (text) => withParts({ type: 'delta', rows: [{ label: 'l', from: text, to: '2' }] })],
      ['a delta to', (text) => withParts({ type: 'delta', rows: [{ label: 'l', from: '1', to: text }] })],
      ['a table column', (text) => withParts({ type: 'table', columns: [text], rows: [] })],
      ['a table cell', (text) => withParts({ type: 'table', columns: ['c'], rows: [[text]] })],
      ['a bars label', (text) => withParts({ type: 'bars', items: [{ label: text, value: 1 }] })],
      ['a bars unit', (text) => withParts({ type: 'bars', items: [], unit: text })],
      ['a checklist item', (text) => withParts({ type: 'checklist', items: [{ text, done: true }] })],
    ]

    it('lets a paragraph hold a line feed, and nothing else that is hidden', () => {
      for (const [what, make] of paragraphs) {
        ok(make('one\ntwo'))
        for (const bad of ['a\tb', 'a\rb', 'a\u001bb', 'a‮b', 'a​b', 'a\u0000b', 'a b', 'a\ud800b']) refused(make(bad), /control or hidden/)
        assert.ok(what.length > 0)
      }
    })

    it('lets a line hold no line feed and nothing else that is hidden', () => {
      for (const [, make] of lines) {
        ok(make('one two'))
        for (const bad of ['a\nb', 'a\tb', 'a\u001bb', 'a‮b', 'a​b', 'a\ud800b']) refused(make(bad), /control or hidden/)
      }
    })
  })
})

describe('a mock part', () => {
  const page = '<!doctype html>\n<style>p { color: red }</style>\n<p>\tHello</p>'
  const mock = (extra: object = {}) => ({ type: 'mock', title: 'Layout', html: page, fallback: 'A red line.', ...extra })

  it('is kept as it was written, with its page byte for byte', () => {
    const parsed = parseExplanation(withParts(mock()))
    assert.deepEqual(parsed.ok && parsed.value.parts, [mock()])
  })

  it('has a title, a page and a fallback, none of them empty (white space alone is empty)', () => {
    for (const member of ['title', 'html', 'fallback']) {
      refused(withParts(mock({ [member]: '' })), /empty title, html or fallback/)
      refused(withParts(mock({ [member]: ' \n\t' })), /empty title, html or fallback|control or hidden/)
      refused(withParts(mock({ [member]: undefined })), /must be text/)
      refused(withParts(mock({ [member]: null })), /must be text/)
      refused(withParts(mock({ [member]: 5 })), /must be text/)
    }
  })

  it('refuses a member that no type has, and a mock with no title member in the absent sense of the other parts', () => {
    refused(withParts(mock({ extra: 1 })), /a member that no type has: "extra"/)
  })

  it('takes the limits and refuses one character more: a title of 100, a page of 60,000, a fallback of 1,000, two to an explanation', () => {
    ok(withParts(mock({ title: x(100) })))
    refused(withParts(mock({ title: x(101) })), /longer than 100/)
    ok(withParts(mock({ html: x(60_000) })))
    refused(withParts(mock({ html: x(60_001) })), /longer than 60000/)
    ok(withParts(mock({ fallback: x(1000) })))
    refused(withParts(mock({ fallback: x(1001) })), /longer than 1000/)
    ok(withParts(mock(), mock()))
    refused(withParts(mock(), mock(), mock()), /more than 2 mock parts/)
    refused(withParts(mock(), { type: 'text', text: 't' }, mock(), mock()), /more than 2 mock parts/)
  })

  it('counts the characters of a page, not its bytes', () => {
    ok(withParts(mock({ html: '\u{1F600}'.repeat(60_000) })))
    refused(withParts(mock({ html: '\u{1F600}'.repeat(60_001) })))
  })

  it('leaves the pages out of the whole 30,000, and counts the rest of the mocks (title, fallback) in it', () => {
    const text = { type: 'text', text: x(1650) }
    const texts = Array.from({ length: 17 }, () => text)
    const pages = [mock({ html: x(60_000), fallback: 'f' }), mock({ html: x(60_000), fallback: 'f' })]
    assert.equal(canonicalJson(withParts(...texts, ...pages)).length > 30_000 + 100_000, true)
    ok(withParts(...texts, ...pages))
    const fallbacks = [mock({ html: x(60_000), fallback: x(1000) }), mock({ html: x(60_000), fallback: x(1000) })]
    refused(withParts(...texts, ...fallbacks), /longer than 30000/)
  })

  it('lets a page hold line feeds and tabs, and a fallback line feeds, and nothing else that is hidden', () => {
    ok(withParts(mock({ html: 'a\nb\tc' })))
    ok(withParts(mock({ fallback: 'one\ntwo' })))
    for (const bad of ['a\rb', 'a\u001bb', 'a\u202eb', 'a\u200bb', 'a\u0000b', 'a\ud800b']) refused(withParts(mock({ html: bad })), /control or hidden/)
    for (const bad of ['a\tb', 'a\rb', 'a\u001bb', 'a\u202eb', 'a\u200bb', 'a\ud800b']) refused(withParts(mock({ fallback: bad })), /control or hidden/)
    for (const bad of ['a\nb', 'a\tb', 'a\u001bb', 'a\u202eb', 'a\u200bb', 'a\ud800b']) refused(withParts(mock({ title: bad })), /control or hidden/)
  })

  describe('the three subdivision flags (England, Scotland, Wales)', () => {
    const flags = {
      England: '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}',
      Scotland: '\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}',
      Wales: '\u{1f3f4}\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}',
    }
    const places: readonly (readonly [string, (text: string) => unknown])[] = [
      ['the html of a page', (text) => withParts(mock({ html: `<p>${text}</p>` }))],
      ['the fallback of a page', (text) => withParts(mock({ fallback: `Shows ${text}` }))],
      ['the summary', (text) => ({ summary: `Decide ${text}.`, background, parts: [] })],
      ['a paragraph', (text) => withParts({ type: 'text', title: 'T', text: `The ${text} line.` })],
    ]

    it('pass whole in the html and the fallback of a page, the summary and a paragraph', () => {
      for (const [, flag] of Object.entries(flags)) for (const [, make] of places) ok(make(flag))
    })

    it('are refused as soon as one tag character is alone, beside a flag or inside it, or the flag is of another subdivision', () => {
      const lone = '\u{e0067}'
      const other = '\u{1f3f4}\u{e0067}\u{e0062}\u{e0066}\u{e0072}\u{e007f}'
      const cut = flags.England.slice(0, -2)
      for (const [, make] of places) {
        for (const bad of [lone, `${flags.Wales}${lone}`, `${lone}${flags.Wales}`, other, cut, `${flags.Scotland.slice(0, 4)}${lone}${flags.Scotland.slice(4)}`]) refused(make(bad), /control or hidden/)
      }
    })
  })

  it('names mock among the types that exist when a type is not one of them', () => {
    refused(withParts({ type: 'movie' }), /text, delta, table, bars, checklist, caution, source, mock/)
  })

  it('puts its fallback into the plain text, after the cautions and before the terms', () => {
    const explanation = { ...full(), background: { about: 'About it.', whyNow: '', ifNobodyDecides: '', terms: [{ term: 'a', meaning: 'b' }] }, parts: [mock({ fallback: 'Shows a red line.' }), { type: 'caution', text: 'Care.' }, mock({ fallback: 'Shows two.' })] }
    assert.equal(plainTextOf(explanation as never, 4000), `${explanation.summary}\nAbout it.\nCare.\nShows a red line.\nShows two.\na: b`)
  })
})

describe('the plain text of an explanation, and the context that goes with it', () => {
  it('is the summary, the texts of the background that are not empty, each caution, then each term, one to a line', () => {
    const explanation = { ...full(), background: { about: 'About it.', whyNow: '', ifNobodyDecides: 'Nothing moves.', terms: [{ term: 'a', meaning: 'b' }, { term: 'c', meaning: 'd' }] }, parts: [{ type: 'source', text: 'Not here.' }, { type: 'caution', text: 'Care one.' }, { type: 'caution', text: 'Care two.' }] }
    assert.equal(plainTextOf(explanation as never, 4000), `${explanation.summary}\nAbout it.\nNothing moves.\nCare one.\nCare two.\na: b\nc: d`)
  })

  it('stops before the piece that would pass the limit, and the summary is always there', () => {
    const explanation = { summary: 'Summary.', background: { about: x(30), whyNow: 'Short.', ifNobodyDecides: '' }, parts: [{ type: 'caution', text: 'Care.' }] } as never
    assert.equal(plainTextOf(explanation, 8), 'Summary.')
    assert.equal(plainTextOf(explanation, 39), `Summary.\n${x(30)}`)
    assert.equal(plainTextOf(explanation, 45), `Summary.\n${x(30)}`)
    assert.equal(plainTextOf(explanation, 46), `Summary.\n${x(30)}\nShort.`)
    assert.equal(plainTextOf(explanation, 52), `Summary.\n${x(30)}\nShort.\nCare.`)
  })

  it('has a context that begins with the summary, the white space before each left out', () => {
    const explanation = { summary: '  Decide.', background, parts: [] } as never
    assert.equal(contextProblem(explanation, 'Decide. And more.'), null)
    assert.equal(contextProblem(explanation, '\n  Decide.'), null)
    assert.match(contextProblem(explanation, 'Something else.') ?? '', /begin with the summary/)
    assert.equal(contextProblem({ summary: '', background, parts: [] } as never, 'Anything.'), null)
  })
})

describe('filing a request with an explanation', () => {
  let p: Paths
  const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const ask = (extra: object = {}) => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'ask', from: 'SWE1', kind: 'question', title: 'Second agent?', context: '', options: [], explanation: full(), ...extra }), deps()).stdout) as { result?: { id: string }; error?: { status: number; message: string } }
  const add = (input: object) => requestCommand(p, ['add'], { from: 'SWE1' }, JSON.stringify({ title: 'Second agent?', ...input }), NOW)

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-explanation-')))
  })

  it('stores the explanation with the request, and fills an empty context with its plain text', () => {
    const { result } = ask()
    const stored = readRequest(p, result?.id ?? '')
    assert.deepEqual(stored?.explanation, full())
    assert.equal(stored?.context, plainTextOf(full() as never, 4000))
    assert.equal(stored?.context.startsWith(full().summary), true)
  })

  it('keeps a context that begins with the summary, and what the author writes after it', () => {
    const context = `${full().summary}\nThe rest is the author's.`
    assert.equal(readRequest(p, ask({ context }).result?.id ?? '')?.context, context)
    assert.equal(readRequest(p, ask({ context: `  \n${full().summary}` }).result?.id ?? '')?.context, full().summary)
  })

  it('refuses a context that does not begin with the summary (400), and files nothing', () => {
    const { error } = ask({ context: 'Something else.' })
    assert.equal(error?.status, 400)
    assert.match(error?.message ?? '', /begin with the summary/)
    assert.deepEqual(readRequests(p), [])
  })

  it('refuses an explanation that does not fit (400), with the reason and without the text', () => {
    for (const explanation of [{ ...full(), parts: [{ type: 'tabel' }] }, { ...full(), summary: x(301) }, 'text', { ...full(), background: null }]) {
      const { error } = ask({ explanation })
      assert.equal(error?.status, 400)
      assert.match(error?.message ?? '', /^explanation: /)
    }
    assert.doesNotMatch(ask({ explanation: { ...full(), summary: `${x(300)}secret words` } }).error?.message ?? '', /secret words/)
    assert.deepEqual(readRequests(p), [])
  })

  it('makes the same request as `scrum request add`', () => {
    const viaOp = readRequest(p, ask().result?.id ?? '')!
    assert.match(add({ explanation: full() }), /^added: /)
    const viaCommand = readRequests(p).find((one) => one.id !== viaOp.id)!
    const { id: _a, createdAt: _b, ...mine } = viaOp
    const { id: _c, createdAt: _d, ...theirs } = viaCommand
    assert.deepEqual(mine, theirs)
  })

  it('is refused by `scrum request add` for what the op refuses, and files nothing', () => {
    assert.match(add({ explanation: { ...full(), parts: [{ type: 'tabel' }] } }), /^could not add: explanation: .*"tabel"/)
    assert.match(add({ explanation: full(), context: 'Something else.' }), /^could not add: the request's context does not begin with the summary/)
    assert.match(add({ explanation: { ...full(), summary: 'S.\nT.' } }), /control or hidden/)
    assert.deepEqual(readRequests(p), [])
  })

  it('files a request without an explanation as it was: a context of its own, none added', () => {
    assert.match(add({ context: 'Plain context.' }), /^added: /)
    const [stored] = readRequests(p)
    assert.deepEqual([stored?.context, 'explanation' in (stored ?? {})], ['Plain context.', false])
    assert.match(add({ explanation: null, context: 'More.' }), /^added: /)
    assert.equal(readRequests(p).some((one) => 'explanation' in one), false)
  })

  it('is listed in the view as it was kept, and a kept explanation that does not fit is left out while the request stays', () => {
    const stored = readRequest(p, ask().result?.id ?? '')!
    assert.deepEqual(storedRequestOf(stored).explanation, full())
    assert.equal(storedRequestOf(stored).context, stored.context)
    const broken = { ...stored, explanation: { ...full(), parts: [{ type: 'tabel' }] } } as never
    writeRequest(p, broken)
    const shown = storedRequestOf(broken)
    assert.deepEqual([shown.explanation, shown.title], [undefined, 'Second agent?'])
  })

  it('does not change a request that has none: its projection has no explanation', () => {
    assert.match(add({}), /^added: /)
    assert.equal('explanation' in storedRequestOf(readRequests(p)[0]!), false)
  })

  it('counts for the limit of requests waiting, as any request', () => {
    for (let i = 0; i < 20; i += 1) assert.ok(ask().result?.id)
    assert.equal(ask().error?.status, 429)
  })

  it('is not read from a request that has options by another rule: the options and the explanation are separate', () => {
    const parsed = parseNewRequest({ title: 'T', kind: 'proposal', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }], explanation: full() }, 'SWE1', NOW, 'r-20261008-050000-abcd')
    assert.equal(parsed.ok && parsed.value.options.length, 2)
    assert.equal(parsed.ok && parsed.value.explanation?.summary, full().summary)
  })
})
