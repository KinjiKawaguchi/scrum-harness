import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubReaderGate } from '../src/adapters/github/reader-gate.ts'
import { parseAlerts } from '../src/alerts/config.ts'
import { lintAll } from '../src/findings/lint.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { evaluateMainRed } from '../src/mainwatch/evaluate.ts'
import type { MainRecord } from '../src/mainwatch/record.ts'
import type { OpenPull, ReaderGate } from '../src/ports/reader-gate.ts'
import type { PassCheckSource } from '../src/ports/pass-check.ts'
import { readReaderRecord, refreshReaderGate, type ReaderRecord } from '../src/readergate/record.ts'
import { lintMergeStuck } from '../src/readergate/stuck.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const HEAD = 'a4a0f17116b55718bf5f784171cd35f027f0e918'
const gated: Config = parseConfig({ ...base, readerGate: { repos: ['acme/app'], readers: ['bob'] }, alerts: parseAlerts({ enabled: true, mainWatch: { repos: ['acme/app'] } }) }) as Config

const red = (minutes: number | null): MainRecord => ({
  at: NOW.toISOString(),
  repos: { 'acme/app': { sha: 'b'.repeat(40), redSince: minutes === null ? null : iso(minutes), failing: [{ name: 'e2e', failedStep: 'Install tools', url: 'https://example.test/run/1', runId: 1 }] } },
})
const reader = (extra: Partial<ReaderRecord> = {}): ReaderRecord => ({
  at: NOW.toISOString(),
  repos: {},
  ready: { 'acme/app': { '7': { head: HEAD, since: iso(100), title: 'feat: a thing', url: 'https://example.test/pull/7', author: 'alice' }, '9': { head: HEAD, since: iso(80), title: 'fix: another', url: 'https://example.test/pull/9' } } },
  fixMain: { 'acme/app': { '12': { title: 'fix: the red check', url: 'https://example.test/pull/12' } } },
  ...extra,
})
const message = (record: MainRecord, stored?: ReaderRecord | null): string => evaluateMainRed(record, gated, NOW, stored).findings[0]?.message ?? ''

describe('M-MAIN-RED names what waits behind a red main', () => {
  it('names the pull request with the fix-main label, and the merge-ready ones with who opened each', () => {
    const text = message(red(45), reader())
    assert.match(text, /e2e \(step "Install tools"\)\./)
    assert.match(text, /The fix on its way: acme\/app#12\./)
    assert.match(text, /Merge-ready and waiting behind it: acme\/app#7 \(alice\), acme\/app#9; tell their authors\./)
  })

  it('says there is no fix when none is open, and names no waiting pull request when none waits', () => {
    const text = message(red(45), reader({ fixMain: { 'acme/app': {} }, ready: { 'acme/app': {} } }))
    assert.match(text, /No pull request with the fix-main label is open\./)
    assert.doesNotMatch(text, /waiting behind it/)
  })

  it('says nothing more without a read of the reader gate, and for a repository it did not read', () => {
    for (const stored of [null, undefined, reader({ fixMain: {}, ready: {} }), { at: NOW.toISOString(), repos: {} }]) {
      const text = message(red(45), stored)
      assert.doesNotMatch(text, /waiting behind it|fix on its way/, JSON.stringify(stored))
    }
    assert.equal(message(red(45), null), 'The main branch of acme/app has had a failing check for 45 min: e2e (step "Install tools").')
  })

  it('does not say that no fix is open when it was not read: the pull requests of the repository were never read, or the record is of an earlier read', () => {
    const NO_FIX = /No pull request with the fix-main label/
    assert.doesNotMatch(message(red(45), reader({ fixMain: { 'acme/other': {} } })), NO_FIX)
    assert.doesNotMatch(message(red(45), reader({ fixMain: undefined })), NO_FIX)
    assert.doesNotMatch(message(red(45), { at: NOW.toISOString(), repos: {}, ready: { 'acme/app': {} } }), NO_FIX)
    assert.doesNotMatch(message(red(45), reader({ fixMain: { 'acme/other': {} } })), /waiting behind it/)
  })

  it('names a fix that is merge-ready itself as the fix only, not also as waiting behind it', () => {
    const text = message(red(45), reader({ ready: { 'acme/app': { '12': { head: HEAD, since: iso(10), title: 'fix: the red check', url: 'u', author: 'bob' }, '7': { head: HEAD, since: iso(100), title: 't', url: 'u', author: 'alice' } } } }))
    assert.match(text, /The fix on its way: acme\/app#12\. Merge-ready and waiting behind it: acme\/app#7 \(alice\); tell their authors\./)
  })

  it('is no finding while main is green', () => {
    assert.deepEqual(evaluateMainRed(red(null), gated, NOW, reader()).findings, [])
  })
})

describe('the reader gate keeps who opened a pull request and the fix on its way', () => {
  const pull = (extra: Partial<OpenPull> = {}): OpenPull => ({ number: 7, title: 'feat: a thing', url: 'https://example.test/pull/7', headSha: HEAD, isDraft: false, labels: ['merge-ready'], closes: [], author: 'alice', ...extra })
  const readerPort = (pulls: readonly OpenPull[]): ReaderGate => ({ openPulls: () => pulls, checkAt: () => ({ result: 'none', finishedAt: null }), issueNeedsReader: () => false, hasPass: () => false, hasLine: () => false })
  const source: PassCheckSource = {
    pull: () => ({ state: 'open', isDraft: false, isSameRepo: true, headSha: HEAD, baseRef: 'main', labels: ['merge-ready'], body: 'Plain.' }),
    commits: () => [{ sha: HEAD, parents: ['c'.repeat(40)] }],
    events: () => [{ kind: 'label', at: iso(100), actor: 'lead' }],
    comments: () => [{ author: 'lead', at: iso(101), body: `Checked ${HEAD.slice(0, 8)}: go` }],
    isOnBranch: () => false,
    issueBody: () => '',
  }
  const read = (pulls: readonly OpenPull[]): ReaderRecord | null => {
    const path = paths(mkdtempSync(join(tmpdir(), 'mr-'))).readerGate
    refreshReaderGate(gated, { ...fakePorts(), readerGate: readerPort(pulls), passCheck: source }, path, NOW)
    return readReaderRecord(path)
  }

  it('keeps the author of a merge-ready pull request, and the open pull requests that carry the fix-main label', () => {
    const record = read([pull(), pull({ number: 12, title: 'fix: the red check', url: 'https://example.test/pull/12', labels: ['fix-main'], author: 'bob' }), pull({ number: 13, labels: [] })])
    assert.equal(record?.ready?.['acme/app']?.['7']?.author, 'alice')
    assert.deepEqual(record?.fixMain?.['acme/app'], { '12': { title: 'fix: the red check', url: 'https://example.test/pull/12' } })
  })

  it('keeps no fix-main record for a repository whose pull requests could not be read, and keeps the earlier one', () => {
    const path = paths(mkdtempSync(join(tmpdir(), 'mr-'))).readerGate
    const ports = (pulls: readonly OpenPull[] | null) => ({ ...fakePorts(), readerGate: { ...readerPort([]), openPulls: () => pulls }, passCheck: source })
    refreshReaderGate(gated, ports(null), path, NOW)
    assert.equal(readReaderRecord(path)?.fixMain?.['acme/app'], undefined)
    refreshReaderGate(gated, ports([pull({ number: 12, labels: ['fix-main'] })]), path, new Date(NOW.getTime() + 11 * 60_000))
    assert.deepEqual(Object.keys(readReaderRecord(path)?.fixMain?.['acme/app'] ?? {}), ['12'])
    refreshReaderGate(gated, ports(null), path, new Date(NOW.getTime() + 22 * 60_000))
    assert.deepEqual(Object.keys(readReaderRecord(path)?.fixMain?.['acme/app'] ?? {}), ['12'])
  })

  it('leaves the author out when the code host did not say', () => {
    const { author: _, ...unknown } = pull()
    assert.equal('author' in (read([unknown])?.ready?.['acme/app']?.['7'] ?? {}), false)
  })

  it('reads the author of a pull request from the code host', () => {
    const run = (): string => [{ number: 7, title: 't', html_url: 'u', head: { sha: HEAD }, labels: [], user: { login: 'alice' } }, { number: 8, title: 't', html_url: 'u', head: { sha: HEAD }, labels: [], user: null }].map((one) => JSON.stringify(one)).join('\n')
    assert.deepEqual(githubReaderGate(run).openPulls('acme/app')?.map((one) => one.author), ['alice', undefined])
  })
})

describe('M-MERGE-READY-STUCK says what holds the pull request', () => {
  const lint = (main: MainRecord | null | undefined) => lintMergeStuck(reader(), gated, NOW, main)

  it('names the red main and the check that fails, since when, and says a train merges only a fix meanwhile', () => {
    const text = lint(red(300))[0]?.message ?? ''
    assert.match(text, /Main of acme\/app is red since \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z \(e2e \(step "Install tools"\)\), and a train merges only a fix meanwhile\./)
  })

  it('sends the lead to look at a pause, a held train and a train of one when main is green', () => {
    assert.match(lint(red(null))[0]?.message ?? '', /Main is green, so look at a pause, a held train, and whether a train of one is allowed\./)
  })

  it('says it does not know when main is not watched, or the repository is not among the ones read', () => {
    const other: MainRecord = { at: NOW.toISOString(), repos: { 'acme/other': { sha: 'c'.repeat(40), redSince: null, failing: [] } } }
    for (const main of [null, undefined, other, { at: NOW.toISOString(), repos: {} }]) {
      assert.match(lint(main)[0]?.message ?? '', /Whether main is red is not known here\./)
      assert.doesNotMatch(lint(main)[0]?.message ?? '', /Main is green/)
    }
  })

  it('tells the lead after an hour by default', () => {
    assert.equal(lintMergeStuck({ ...reader(), ready: { 'acme/app': { '7': { head: HEAD, since: iso(59), title: 't', url: 'u' } } } }, gated, NOW, null).length, 0)
    assert.equal(lintMergeStuck({ ...reader(), ready: { 'acme/app': { '7': { head: HEAD, since: iso(60), title: 't', url: 'u' } } } }, gated, NOW, null).length, 1)
  })
})

describe('the lint run hands the records on', () => {
  const context = { snapshot: { fetchedAt: NOW.toISOString(), items: [], openIssues: [] }, members: [], acks: [], config: gated, now: NOW, mainChecks: red(300), readerGate: reader() } as unknown as Parameters<typeof lintAll>[0]
  const found = lintAll(context).active

  it('names what waits behind a red main in M-MAIN-RED', () => {
    assert.match(found.find((finding) => finding.rule === 'M-MAIN-RED')?.message ?? '', /The fix on its way: acme\/app#12\..*acme\/app#7 \(alice\)/)
  })

  it('names the red main in what holds a merge-ready pull request', () => {
    assert.match(found.find((finding) => finding.rule === 'M-MERGE-READY-STUCK')?.message ?? '', /Main of acme\/app is red since/)
  })
})
