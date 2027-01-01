import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubReaderGate } from '../src/adapters/github/reader-gate.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { PassCheckSource, PullComment, PullEvent, PullFacts } from '../src/ports/pass-check.ts'
import type { OpenPull, ReaderGate } from '../src/ports/reader-gate.ts'
import { parseReaderGate } from '../src/readergate/config.ts'
import { readReaderRecord, refreshReaderGate, type ReaderRecord } from '../src/readergate/record.ts'
import { lintMergeOrder, lintMergeStuck } from '../src/readergate/stuck.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const HEAD = 'a4a0f17116b55718bf5f784171cd35f027f0e918'
const gated: Config = parseConfig({ ...base, readerGate: { repos: ['acme/app'], readers: ['bob'] } }) as Config
const pull = (extra: Partial<OpenPull> = {}): OpenPull => ({ number: 7, title: 'feat: a thing', url: 'https://example.test/pull/7', headSha: HEAD, isDraft: false, labels: ['merge-ready'], closes: [], ...extra })

type World = { pull: PullFacts | null; events: readonly PullEvent[] | null; comments: readonly PullComment[] | null }
const facts: PullFacts = { state: 'open', isDraft: false, isSameRepo: true, headSha: HEAD, baseRef: 'main', labels: ['merge-ready'], body: 'Plain.' }
const go = (minutesAgo: number): PullComment => ({ author: 'lead', at: iso(minutesAgo), body: `Checked ${HEAD.slice(0, 8)}: go` })
const label = (minutesAgo: number): PullEvent => ({ kind: 'label', at: iso(minutesAgo), actor: 'lead' })
const world = (over: Partial<World> = {}): World => ({ pull: facts, events: [label(100)], comments: [go(101)], ...over })
const source = (w: World): PassCheckSource => ({
  pull: () => w.pull,
  commits: () => [{ sha: HEAD, parents: ['c'.repeat(40)] }],
  events: () => w.events,
  comments: () => w.comments,
  isOnBranch: () => false,
  issueBody: () => '',
})
const readerPort = (pulls: readonly OpenPull[] | null): ReaderGate => ({ openPulls: () => pulls, checkAt: () => ({ result: 'none', finishedAt: null }), issueNeedsReader: () => false, hasPass: () => false, hasLine: () => false })
const state = () => paths(mkdtempSync(join(tmpdir(), 'sr-'))).readerGate
const refresh = (w: World, pulls: readonly OpenPull[] | null, path: string, now: Date = NOW) => refreshReaderGate(gated, { ...fakePorts(), readerGate: readerPort(pulls), passCheck: source(w) }, path, now)
const ready = (path: string) => readReaderRecord(path)?.ready?.['acme/app']
const misordered = (path: string) => readReaderRecord(path)?.misordered?.['acme/app']
const ENTRY = { head: HEAD, title: 'feat: a thing', url: 'https://example.test/pull/7' }

describe('the pull requests that carry the handoff label and pass the check', () => {
  it('keeps one whose go stands, with the time the label was put on', () => {
    const path = state()
    assert.equal(refresh(world(), [pull()], path), null)
    assert.deepEqual(ready(path), { '7': { head: HEAD, since: iso(100), title: 'feat: a thing', url: 'https://example.test/pull/7' } })
  })
  it('takes the newest time of the label when it was put on again', () => {
    const path = state()
    refresh(world({ events: [label(200), label(100)], comments: [go(101)] }), [pull()], path)
    assert.equal(ready(path)?.['7']?.since, iso(100))
  })
  it('keeps nothing for a draft, a pull request without the label, or one that does not pass the check', () => {
    const none = (w: World, pulls: readonly OpenPull[]) => { const path = state(); refresh(w, pulls, path); return ready(path) }
    assert.deepEqual(none(world(), [pull({ isDraft: true })]), {})
    assert.deepEqual(none(world(), [pull({ labels: [] })]), {})
    assert.deepEqual(none(world({ pull: { ...facts, labels: [] } }), [pull()]), {})
  })
  it('keeps nothing for a pull request a person holds by the hold label, whether its go stands or not', () => {
    const held = { ...facts, labels: ['merge-ready', 'hold'] }
    for (const comments of [[go(101)], [go(99)]]) {
      const path = state()
      refresh(world({ pull: held, comments }), [pull({ labels: held.labels })], path)
      assert.deepEqual(ready(path), {})
      assert.deepEqual(misordered(path), {})
    }
  })
  it('leaves out one whose go was written after the label, and tells it apart as misordered, with the two times', () => {
    const path = state()
    refresh(world({ events: [label(100)], comments: [go(99)] }), [pull()], path)
    assert.deepEqual(ready(path), {})
    assert.deepEqual(misordered(path), { '7': { kind: 'after-label', labelAt: iso(100), goAt: iso(99), ...ENTRY } })
  })
  it('leaves out one whose head moved after the go (the go names another commit), and tells it apart as misordered', () => {
    const path = state()
    refresh(world({ comments: [{ author: 'lead', at: iso(101), body: 'Checked deadbeef0: go' }] }), [pull()], path)
    assert.deepEqual(ready(path), {})
    assert.deepEqual(misordered(path), { '7': { kind: 'moved', labelAt: iso(100), goAt: iso(101), ...ENTRY } })
  })
  it('does not take an older go that names the head for a go after the label: the newest go before the label is the one that counts', () => {
    const path = state()
    refresh(world({ events: [label(100)], comments: [go(300), { author: 'lead', at: iso(200), body: 'Checked deadbeef0: go' }] }), [pull()], path)
    assert.deepEqual(misordered(path), { '7': { kind: 'moved', labelAt: iso(100), goAt: iso(200), ...ENTRY } })
  })
  it('keeps what it had of the misordered ones when a read could not be answered', () => {
    const path = state()
    refresh(world({ events: [label(100)], comments: [go(99)] }), [pull()], path)
    refresh(world({ comments: null }), [pull()], path, new Date(NOW.getTime() + 11 * 60_000))
    assert.deepEqual(Object.keys(misordered(path) ?? {}), ['7'])
  })
  it('tells apart one whose branch was force-pushed after the label, with no time of the go', () => {
    const path = state()
    refresh(world({ events: [label(100), { kind: 'force', at: iso(50), actor: 'lead' }] }), [pull()], path)
    assert.deepEqual(misordered(path), { '7': { kind: 'moved', labelAt: iso(100), goAt: null, ...ENTRY } })
  })
  it('does not tell apart one with no go at all, one that stands, a go of someone else after the label, a draft, or a pull request without the label', () => {
    const none = (w: World, pulls: readonly OpenPull[] = [pull()]) => { const path = state(); refresh(w, pulls, path); return misordered(path) }
    assert.deepEqual(none(world({ comments: [] })), {})
    assert.deepEqual(none(world()), {})
    assert.deepEqual(none(world({ events: [label(100)], comments: [{ ...go(99), author: 'mallory' }] })), {})
    assert.deepEqual(none(world({ events: [label(100)], comments: [go(99)] }), [pull({ labels: [] })]), {})
    assert.deepEqual(none(world({ events: [label(100)], comments: [go(99)] }), [pull({ isDraft: true })]), {})
  })
  it('keeps what it had, and tries again, when a read of the pull request could not be answered', () => {
    const path = state()
    refresh(world(), [pull()], path)
    assert.equal(refresh(world({ comments: null }), [pull()], path, new Date(NOW.getTime() + 11 * 60_000)), 'the pull requests of acme/app could not be read for the reader gate')
    assert.deepEqual(Object.keys(ready(path) ?? {}), ['7'])
  })
  it('reads the checks of the pull requests that carry the label only', () => {
    let reads = 0
    const counted: PassCheckSource = { ...source(world()), pull: () => { reads += 1; return facts } }
    refreshReaderGate(gated, { ...fakePorts(), readerGate: readerPort([pull(), pull({ number: 8, labels: [] }), pull({ number: 9, labels: ['other'] })]), passCheck: counted }, state(), NOW)
    assert.equal(reads, 1)
  })
})

describe('M-MERGE-READY-STUCK', () => {
  const record = (sinceMinutesAgo: number, head = HEAD): ReaderRecord => ({ at: NOW.toISOString(), repos: {}, ready: { 'acme/app': { '7': { head, since: iso(sinceMinutesAgo), title: 'feat: a thing', url: 'https://example.test/pull/7' } } } })
  const lint = (stored: ReaderRecord | null, config: Config = gated) => lintMergeStuck(stored, config, NOW)

  it('tells the lead once the label has been on for 60 minutes, with the number, the time, the span and what to do', () => {
    assert.deepEqual(lint(record(59)), [])
    const [finding, ...rest] = lint(record(60))
    assert.equal(rest.length, 0)
    assert.equal(finding?.rule, 'M-MERGE-READY-STUCK')
    assert.equal(finding?.subject, 'acme/app#7')
    assert.equal(finding?.severity, 'medium')
    assert.equal(finding?.key, `M-MERGE-READY-STUCK:acme/app#7:${HEAD}`)
    assert.match(finding?.message ?? '', /acme\/app#7 .*carried the handoff label since \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z \(60 minutes\).*no train has taken it/)
    assert.match(finding?.fix ?? '', /Tell the lead/)
  })
  it('makes a new head a new finding', () => {
    assert.notEqual(lint(record(120))[0]?.key, lint(record(120, 'b'.repeat(40)))[0]?.key)
  })
  it('says nothing without a record, without the section, or with a record of an earlier read that has no such list', () => {
    assert.deepEqual(lint(null), [])
    assert.deepEqual(lint(record(300), parseConfig({ ...base }) as Config), [])
    assert.deepEqual(lint({ at: NOW.toISOString(), repos: {} }), [])
  })
  it('uses the time the configuration gives', () => {
    const quick = parseConfig({ ...base, readerGate: { repos: ['acme/app'], readers: ['bob'], stuckMinutes: 20 } }) as Config
    assert.equal(lint(record(20), quick).length, 1)
    assert.deepEqual(lint(record(19), quick), [])
  })
  it('shows a title of any length as one line of at most 100 characters', () => {
    const stuck = { ...record(100), ready: { 'acme/app': { '7': { head: HEAD, since: iso(100), title: `${'x'.repeat(150)}\n   second   line`, url: 'u' } } } }
    const message = lint(stuck)[0]?.message ?? ''
    assert.equal(message.includes('second'), false)
    assert.match(message, new RegExp(`${'x'.repeat(100)}\\.`))
    assert.equal(message.includes('x'.repeat(101)), false)
  })
  it('says nothing for a time that is not a time', () => {
    assert.deepEqual(lint({ ...record(100), ready: { 'acme/app': { '7': { head: HEAD, since: 'never', title: 't', url: 'u' } } } }), [])
  })
})

describe('M-MERGE-READY-ORDER', () => {
  const record = (kind: 'after-label' | 'moved', goAt: string | null): ReaderRecord => ({ at: NOW.toISOString(), repos: {}, misordered: { 'acme/app': { '7': { kind, labelAt: iso(1), goAt, ...ENTRY } } } })

  it('shows a title of any length as one line of at most 100 characters', () => {
    const entry = { kind: 'moved' as const, labelAt: iso(1), goAt: null, head: HEAD, title: `${'x'.repeat(150)}\n   second   line`, url: 'u' }
    const message = lintMergeOrder({ at: NOW.toISOString(), repos: {}, misordered: { 'acme/app': { '7': entry } } }, gated)[0]?.message ?? ''
    assert.equal(message.includes('second'), false)
    assert.equal(message.includes('x'.repeat(101)), false)
    assert.match(message, new RegExp(`${'x'.repeat(100)}$`))
  })
  it('tells the lead at once, with the number, the time of the label and of the go, and what to do', () => {
    const [finding, ...rest] = lintMergeOrder(record('after-label', iso(0)), gated)
    assert.equal(rest.length, 0)
    assert.equal(finding?.rule, 'M-MERGE-READY-ORDER')
    assert.equal(finding?.subject, 'acme/app#7')
    assert.equal(finding?.key, `M-MERGE-READY-ORDER:acme/app#7:${HEAD}`)
    assert.match(finding?.message ?? '', /acme\/app#7 .*carried the handoff label since \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z, but its go does not stand: the go was written at \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z, after the label/)
    assert.match(finding?.fix ?? '', /Take the label off and put it on again/)
  })
  it('says that the head moved after the go, or that the branch was force-pushed', () => {
    assert.match(lintMergeOrder(record('moved', iso(5)), gated)[0]?.message ?? '', /the head moved after the go \(written at /)
    assert.match(lintMergeOrder(record('moved', null), gated)[0]?.message ?? '', /the branch was force-pushed after the label/)
  })
  it('says nothing without a record, without the section, or with a record that has no such list', () => {
    assert.deepEqual(lintMergeOrder(null, gated), [])
    assert.deepEqual(lintMergeOrder(record('moved', null), parseConfig({ ...base }) as Config), [])
    assert.deepEqual(lintMergeOrder({ at: NOW.toISOString(), repos: {} }, gated), [])
  })
})

describe('stuckMinutes and the labels of a pull request', () => {
  it('is 60 by default, takes a number of minutes, and refuses another kind of value', () => {
    assert.equal(parseReaderGate({ repos: ['acme/app'], readers: ['bob'] })?.stuckMinutes, 60)
    assert.equal(parseReaderGate({ repos: ['acme/app'], readers: ['bob'], stuckMinutes: 45 })?.stuckMinutes, 45)
    for (const bad of [0, -1, 1.5, '90', 1441, null]) assert.equal(parseReaderGate({ repos: ['acme/app'], readers: ['bob'], stuckMinutes: bad }), null, String(bad))
  })
  it('reads the names of the labels from the list of open pull requests, with the same single REST call', () => {
    const calls: string[][] = []
    const port = githubReaderGate((args) => {
      calls.push([...args])
      return [{ number: 7, title: 't', html_url: 'u', draft: false, body: '', head: { sha: HEAD }, labels: [{ name: 'merge-ready' }, { name: 'x' }, { id: 3 }, null] }, { number: 8, head: { sha: HEAD } }].map((one) => JSON.stringify(one)).join('\n')
    })
    assert.deepEqual(port.openPulls('acme/app')?.map((one) => [one.number, one.labels]), [[7, ['merge-ready', 'x']], [8, []]])
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.includes('graphql'), false)
  })
})
