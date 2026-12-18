import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { storedRequestOf } from '../src/agency-runtime/requests.ts'
import { REQUEST_USAGE, requestCommand } from '../src/requests/command.ts'
import { parseExplanation, plainTextOf } from '../src/requests/explanation.ts'
import { EXPLANATION_POINTS, PAGE_GUIDE } from '../src/requests/guidance.ts'
import { readRequest, readRequests } from '../src/requests/store.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { KEPT_SEQUENCES } from '../src/talk/text-rule.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

const background = { about: 'The web client epic holds the release.', whyNow: 'The forecast says it ends four days late.', ifNobodyDecides: 'The release moves with it.' }
const html = '<!doctype html>\n<style>p { color: red }</style>\n<script>\tdocument.title = "x"\r\n</script>\n<p>Hello</p>'
const page = (extra: object = {}) => ({ html, fallback: 'A page with one red line that says hello.', ...extra })
const explained = (pageValue: unknown = page(), parts: unknown[] = []) => ({ summary: 'Decide which layout the inbox gets.', background, parts, page: pageValue })
const x = (count: number): string => 'x'.repeat(count)
const ok = (value: unknown) => assert.equal(parseExplanation(value).ok, true, JSON.stringify(parseExplanation(value)).slice(0, 200))
const refused = (value: unknown, pattern: RegExp) => {
  const parsed = parseExplanation(value)
  assert.equal(parsed.ok, false, JSON.stringify(value).slice(0, 120))
  if (!parsed.ok) assert.match(parsed.message, pattern)
}

describe("an explanation's page as it is filed", () => {
  it('takes a page and keeps it as it was written', () => {
    const parsed = parseExplanation(explained())
    assert.deepEqual(parsed.ok && parsed.value, explained())
  })

  it('reads a null page as absent, and keeps no page member', () => {
    const parsed = parseExplanation(explained(null))
    assert.equal(parsed.ok && 'page' in parsed.value, false)
  })

  it('refuses a page that is not an object, and a member that no page has, naming it', () => {
    for (const bad of ['<p>hi</p>', 5, [], true]) refused(explained(bad), /the page must be an object/)
    refused(explained(page({ title: 'Layout' })), /the page has a member that no type has: "title"/)
    refused(explained(page({ libraries: [] })), /"libraries"/)
  })

  it('refuses an html or a fallback that is missing or not text', () => {
    for (const member of ['html', 'fallback']) {
      for (const bad of [undefined, null, 5, ['a']]) refused(explained(page({ [member]: bad })), /must be text/)
    }
  })

  it('refuses an empty html and an empty fallback, white space alone being empty, in the words of the node', () => {
    for (const blank of ['', ' ', '\n\t\r ']) refused(explained(page({ html: blank })), /^a request's page is empty$/)
    for (const blank of ['', ' ', '\n ']) refused(explained(page({ fallback: blank })), /^a page's fallback is empty$/)
  })

  it('takes an html of 200,000 characters and a fallback of 2,000, and refuses one more, naming the bound', () => {
    ok(explained(page({ html: x(200_000) })))
    refused(explained(page({ html: x(200_001) })), /^a request's page is longer than 200000 characters$/)
    ok(explained(page({ fallback: x(2000) })))
    refused(explained(page({ fallback: x(2001) })), /^a page's fallback is longer than 2000 characters$/)
  })

  it('counts characters, not UTF-16 units: an emoji is one', () => {
    ok(explained(page({ html: '\u{1F600}'.repeat(200_000) })))
    refused(explained(page({ html: '\u{1F600}'.repeat(200_001) })), /longer than 200000/)
    ok(explained(page({ fallback: '\u{1F600}'.repeat(2000) })))
    refused(explained(page({ fallback: '\u{1F600}'.repeat(2001) })), /longer than 2000/)
  })

  it('lets the html hold newlines, tabs and carriage returns, and the fallback newlines, and nothing else that is hidden', () => {
    ok(explained(page({ html: 'a\nb\tc\rd' })))
    ok(explained(page({ fallback: 'one\ntwo' })))
    for (const bad of ['a\u001bb', 'a\u0000b', 'a\u000bb', 'a\u007fb', 'a\u0085b', 'a‮b', 'a​b', 'a﻿b', 'a\ud800b']) {
      refused(explained(page({ html: bad })), /control or hidden/)
    }
    for (const bad of ['a\tb', 'a\rb', 'a\u001bb', 'a\u0000b', 'a‮b', 'a​b', 'a\ud800b']) refused(explained(page({ fallback: bad })), /control or hidden/)
  })

  it('takes the England, Scotland and Wales flags whole in the html, the fallback and the summary, as the node does, and refuses a tag character on its own', () => {
    const flags = KEPT_SEQUENCES.map((points) => String.fromCodePoint(...points))
    const filed = (where: 'html' | 'fallback' | 'summary', value: string) => (where === 'summary' ? { ...explained(), summary: value } : explained(page({ [where]: value })))
    for (const where of ['html', 'fallback', 'summary'] as const) {
      for (const flag of flags) ok(filed(where, `Go ${flag} team`))
      const loneTags = ['a\u{E0067}b', 'a\u{E007F}b', `${flags[0]}\u{E0067}`, '\u{1F3F4}\u{E0075}\u{E0073}\u{E0074}\u{E0078}\u{E007F}']
      for (const bad of loneTags) refused(filed(where, bad), /control or hidden/)
    }
  })

  it('leaves the html out of the whole 30,000, and counts the fallback in it', () => {
    const texts = Array.from({ length: 17 }, () => ({ type: 'text', text: x(1650) }))
    const big = explained(page({ html: x(200_000), fallback: 'f' }), texts)
    assert.equal(canonicalJson(big).length > 200_000, true)
    ok(big)
    refused(explained(page({ html: 'h', fallback: x(2000) }), texts), /^an explanation is longer than 30000 characters$/)
  })

  it('goes with the parts and the mocks: a page is a member, not a part', () => {
    const mock = { type: 'mock', title: 'Layout', html: '<p>m</p>', fallback: 'A mock.' }
    ok(explained(page(), [mock, mock]))
    refused(explained(page(), [mock, mock, mock]), /more than 2 mock parts/)
    refused({ ...explained(), parts: [{ type: 'page', ...page() }] }, /"page" is not one of/)
  })
})

describe('the plain text of an explanation with a page', () => {
  it("puts the page's fallback right after the summary, before the background, the cautions, the mocks' fallbacks and the terms", () => {
    const parts = [{ type: 'mock', title: 'M', html: '<p>m</p>', fallback: 'Mock words.' }, { type: 'caution', text: 'Care.' }]
    const explanation = { ...explained(page({ fallback: 'Page words.' }), parts), background: { ...background, terms: [{ term: 'a', meaning: 'b' }] } }
    assert.equal(plainTextOf(explanation as never, 4000), `${explanation.summary}\nPage words.\n${background.about}\n${background.whyNow}\n${background.ifNobodyDecides}\nCare.\nMock words.\na: b`)
  })

  it('keeps the fallback when the limit leaves the background out, and has no piece for an explanation without a page', () => {
    const explanation = explained(page({ fallback: 'Page words.' }))
    assert.equal(plainTextOf(explanation as never, explanation.summary.length + 12), `${explanation.summary}\nPage words.`)
    const { page: _page, ...withoutPage } = explanation
    assert.equal(plainTextOf(withoutPage as never, 4000), `${explanation.summary}\n${background.about}\n${background.whyNow}\n${background.ifNobodyDecides}`)
  })
})

describe('filing a request with a page', () => {
  let p: Paths
  const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const ask = (explanation: unknown) => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'ask', from: 'SWE1', kind: 'question', title: 'Layout?', context: '', options: [], explanation }), deps()).stdout) as { result?: { id: string }; error?: { status: number; message: string } }
  const add = (explanation: unknown) => requestCommand(p, ['add'], { from: 'SWE1' }, JSON.stringify({ title: 'Layout?', explanation }), NOW)

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-page-')))
  })

  it('is taken by the ask op, which keeps the page and fills an empty context with the summary and then the fallback', () => {
    const stored = readRequest(p, ask(explained()).result?.id ?? '')
    assert.deepEqual(stored?.explanation, explained())
    assert.ok(stored?.context.startsWith(`${explained().summary}\n${page().fallback}\n`))
  })

  it('is taken by `scrum request add` as by the op', () => {
    assert.match(add(explained()), /^added: /)
    assert.deepEqual(readRequests(p)[0]?.explanation, explained())
  })

  it('is refused by both (the op with 400) for a page beyond a bound or with a stray member, and nothing is filed', () => {
    for (const bad of [page({ html: x(200_001) }), page({ fallback: '' }), page({ extra: 1 })]) {
      const { error } = ask(explained(bad))
      assert.equal(error?.status, 400)
      assert.match(error?.message ?? '', /^explanation: /)
      assert.match(add(explained(bad)), /^could not add: explanation: /)
    }
    assert.deepEqual(readRequests(p), [])
  })

  it('takes a carriage return in the html through the op, and still refuses one anywhere else in the explanation or the request', () => {
    assert.ok(ask(explained(page({ html: '<p>a</p>\r\n' }))).result?.id)
    assert.match(ask(explained(page({ fallback: 'a\rb' }))).error?.message ?? '', /^explanation: a page's fallback holds a control or hidden character$/)
    assert.match(ask({ ...explained(), summary: 'a\rb' }).error?.message ?? '', /^explanation: the summary holds a control or hidden character$/)
    const draft = { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'ask', from: 'SWE1', kind: 'question', title: 'Layout\r?', context: '', options: [], explanation: explained() }
    assert.match(JSON.parse(runRuntime(JSON.stringify(draft), deps()).stdout).error.message, /a text holds a character that is not allowed/)
  })

  it('is carried by the view with the rest of the explanation', () => {
    const stored = readRequest(p, ask(explained()).result?.id ?? '')!
    assert.deepEqual(storedRequestOf(stored).explanation?.page, page())
  })
})

describe('what an agent is told about a page', () => {
  it("names page in the usage of scrum request add, with the guide in Agency's repository and the page_guide tool", () => {
    assert.match(REQUEST_USAGE, /"page":\{"html","fallback"\}/)
    assert.ok(REQUEST_USAGE.includes(PAGE_GUIDE))
    assert.equal(PAGE_GUIDE, 'docs/request-page-guide.md')
    assert.match(REQUEST_USAGE, /page_guide/)
  })

  it('says, as ask_owner does, where a page goes and to read page_guide first', () => {
    assert.ok(EXPLANATION_POINTS.includes('put it in explanation.page, and read page_guide before you write it.'))
  })
})
