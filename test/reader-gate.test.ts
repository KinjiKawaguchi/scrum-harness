import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubReaderGate, isPassFor, requiresReader } from '../src/adapters/github/reader-gate.ts'
import { ackCommand } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { parseReaderGate } from '../src/readergate/config.ts'
import { isWaiting, readReaderRecord, refreshReaderGate, waitingOf } from '../src/readergate/record.ts'
import { lintReaderWaits, readerAckReason } from '../src/readergate/rules.ts'
import type { GatedPull } from '../src/ports/reader-gate.ts'
import { paths } from '../src/store.ts'
import { config as baseConfig } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const gate = { repos: ['acme/app'], reader: 'bob', check: 'pr-result', minutes: 30 }
const gated: Config = { ...baseConfig, readerGate: gate } as Config
const HEAD = 'a'.repeat(40)
const pull = (extra: Partial<GatedPull> = {}): GatedPull => ({ number: 7, title: 'feat: a thing', url: 'https://example.test/pull/7', headSha: HEAD, isDraft: false, check: 'success', greenAt: iso(45), needsReader: true, hasPass: false, ...extra })

describe('parseReaderGate', () => {
  it('takes the repositories and the reader, and fills the check and the minutes', () => {
    assert.deepEqual(parseReaderGate({ repos: ['acme/app'], reader: 'bob' }), gate)
    assert.deepEqual(parseReaderGate({ repos: ['acme/app'], reader: 'bob', check: 'ci', minutes: 10 }), { ...gate, check: 'ci', minutes: 10 })
  })
  it('refuses an unknown key, no repository, a bad repository or reader, and a time of the wrong kind', () => {
    for (const bad of [{ repos: ['acme/app'], reader: 'bob', extra: 1 }, { repos: [], reader: 'bob' }, { repos: ['app'], reader: 'bob' }, { repos: ['acme/app'] }, { repos: ['acme/app'], reader: 'b ob' }, { repos: ['acme/app'], reader: 'bob', minutes: 0 }, { repos: ['acme/app'], reader: 'bob', minutes: 1.5 }, 'bob', null]) {
      assert.equal(parseReaderGate(bad), null, JSON.stringify(bad))
    }
  })
  it('makes a configuration with a bad section unreadable, and leaves one without it as it is', () => {
    const raw = JSON.parse(JSON.stringify({ ...baseConfig, readerGate: undefined })) as Record<string, unknown>
    assert.equal(parseConfig({ ...raw, readerGate: { repos: [] } }), null)
    assert.deepEqual(parseConfig({ ...raw, readerGate: gate })?.readerGate, gate)
    assert.equal(parseConfig(raw)?.readerGate, undefined)
  })
})

describe('the PASS line and the issue body', () => {
  it('counts a PASS line of the reader for this head, whole or as 7 or more characters of it', () => {
    assert.equal(isPassFor(`PASS (bob) at ${HEAD}`, 'bob', HEAD), true)
    assert.equal(isPassFor(`PASS (bob) at ${HEAD.slice(0, 7)}\n\nread it`, 'bob', HEAD), true)
    assert.equal(isPassFor(`  PASS (bob) at ${HEAD.slice(0, 12)}`, 'bob', HEAD), true)
  })
  it('does not count another reader, another head, a short sha, a FAIL, or a PASS that is not at the start', () => {
    assert.equal(isPassFor(`PASS (alice) at ${HEAD}`, 'bob', HEAD), false)
    assert.equal(isPassFor(`PASS (bob) at ${'b'.repeat(40)}`, 'bob', HEAD), false)
    assert.equal(isPassFor(`PASS (bob) at ${HEAD.slice(0, 6)}`, 'bob', HEAD), false)
    assert.equal(isPassFor(`FAIL (bob) at ${HEAD}`, 'bob', HEAD), false)
    assert.equal(isPassFor(`I think PASS (bob) at ${HEAD}`, 'bob', HEAD), false)
    assert.equal(isPassFor(`PASS (bobby) at ${HEAD}`, 'bob', HEAD), false)
  })
  it('reads a reader named in a line of the issue with PASS', () => {
    assert.equal(requiresReader('Merge needs the PASS of bob.', 'bob'), true)
    assert.equal(requiresReader('Merge needs the PASS of alice.', 'bob'), false)
    assert.equal(requiresReader('bob is on the team', 'bob'), false)
  })
})

describe('githubReaderGate', () => {
  const listing = [
    { number: 7, title: 'feat: a thing', url: 'https://example.test/pull/7', isDraft: false, headRefOid: HEAD, statusCheckRollup: [{ name: 'pr-result', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: iso(45) }], closingIssuesReferences: [{ number: 3 }], comments: [{ body: 'hello' }] },
    { number: 8, title: 'fix: b', url: 'https://example.test/pull/8', isDraft: true, headRefOid: 'c'.repeat(40), statusCheckRollup: [{ name: 'pr-result', status: 'IN_PROGRESS', conclusion: null }], closingIssuesReferences: [], comments: [{ body: `PASS (bob) at ${'c'.repeat(40)}` }] },
    { number: 9, title: 'x', url: 'u', isDraft: false, headRefOid: 'd'.repeat(40), statusCheckRollup: [], closingIssuesReferences: null, comments: null },
  ]
  const run = (calls: string[][]) => (args: readonly string[]): string => {
    calls.push([...args])
    if (args[0] === 'pr') return JSON.stringify(listing)
    return JSON.stringify({ body: 'Merge needs the PASS of bob.' })
  }

  it('says where each open pull request stands', () => {
    const calls: string[][] = []
    const read = githubReaderGate(run(calls)).read('acme/app', 'bob', 'pr-result')
    assert.deepEqual(read?.map((one) => [one.number, one.check, one.greenAt !== null, one.needsReader, one.hasPass, one.isDraft]), [[7, 'success', true, true, false, false], [8, 'pending', false, false, true, true], [9, 'none', false, false, false, false]])
    assert.equal(calls.filter((one) => one[0] === 'issue').length, 1)
  })
  it('reads to null when gh fails or answers with something else', () => {
    assert.equal(githubReaderGate(() => { throw new Error('gh failed') }).read('acme/app', 'bob', 'pr-result'), null)
    assert.equal(githubReaderGate(() => 'not json').read('acme/app', 'bob', 'pr-result'), null)
  })
})

describe('the record', () => {
  it('waits for the reader only for a pull request that is open, green, needs the reader, and has no PASS for its head', () => {
    assert.equal(isWaiting(pull()), true)
    for (const other of [{ isDraft: true }, { check: 'pending' }, { check: 'failure' }, { check: 'none' }, { needsReader: false }, { hasPass: true }] as const) assert.equal(isWaiting(pull(other)), false, JSON.stringify(other))
  })
  it('counts from when the check finished, keeps the time for the same head, and starts again for a new one', () => {
    const first = waitingOf([pull()], undefined, NOW)
    assert.equal(first['7']?.since, iso(45))
    assert.equal(waitingOf([pull({ greenAt: iso(5) })], first, NOW)['7']?.since, iso(45))
    assert.equal(waitingOf([pull({ headSha: 'b'.repeat(40), greenAt: iso(5) })], first, NOW)['7']?.since, iso(5))
    assert.equal(waitingOf([pull({ greenAt: null })], undefined, NOW)['7']?.since, NOW.toISOString())
    assert.deepEqual(waitingOf([pull({ hasPass: true })], first, NOW), {})
  })
  it('keeps what it had for a repository that cannot be read, and says so', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-reader-gate-')))
    const ports = { ...fakePorts(), readerGate: { read: () => [pull()] } }
    assert.equal(refreshReaderGate(gated, ports, p.readerGate, NOW), null)
    assert.equal(readReaderRecord(p.readerGate)?.repos['acme/app']?.['7']?.head, HEAD)
    const broken = { ...fakePorts(), readerGate: { read: () => null } }
    assert.match(refreshReaderGate(gated, broken, p.readerGate, NOW) ?? '', /acme\/app could not be read/)
    assert.equal(readReaderRecord(p.readerGate)?.repos['acme/app']?.['7']?.head, HEAD)
  })
  it('does nothing when no gate is configured', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-reader-gate-')))
    assert.equal(refreshReaderGate(baseConfig, fakePorts(), p.readerGate, NOW), null)
    assert.equal(readReaderRecord(p.readerGate), null)
  })
})

describe('M-READER-WAITS', () => {
  const record = (minutesAgo: number, head = HEAD) => ({ at: iso(0), repos: { 'acme/app': { '7': { head, since: iso(minutesAgo), title: 'feat: a thing', url: 'u' } } } })

  it('tells the lead of a pull request that has waited for the PASS for the minutes, naming the pull request, its head and the reader', () => {
    const [finding, ...rest] = lintReaderWaits(record(45), gated, NOW)
    assert.equal(rest.length, 0)
    assert.equal(finding?.rule, 'M-READER-WAITS')
    assert.equal(finding?.subject, 'acme/app#7')
    assert.equal(finding?.severity, 'medium')
    assert.match(finding?.message ?? '', /acme\/app#7 \(head aaaaaaaaaaaa\).*45 minutes.*bob/)
    assert.match(finding?.fix ?? '', /reader is reading acme\/app#7/)
  })
  it('is quiet before the minutes, with no record, and with no gate; a new head is a new finding', () => {
    assert.deepEqual(lintReaderWaits(record(10), gated, NOW), [])
    assert.deepEqual(lintReaderWaits(null, gated, NOW), [])
    assert.deepEqual(lintReaderWaits(record(45), baseConfig, NOW), [])
    assert.notEqual(lintReaderWaits(record(45), gated, NOW)[0]?.key, lintReaderWaits(record(45, 'b'.repeat(40)), gated, NOW)[0]?.key)
  })
})

describe('an acknowledgement of M-READER-WAITS', () => {
  const ack = (reason: string, time = '2h') => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-reader-ack-')))
    return ackCommand(p, ['M-READER-WAITS', 'acme/app#7'], { reason, for: time }, gated, NOW)
  }
  it('takes the fixed reason for the pull request, for two hours at most', () => {
    assert.match(ack(readerAckReason('acme/app#7')), /^Acknowledged/)
    assert.match(ack(readerAckReason('acme/app#7'), '30m'), /^Acknowledged/)
  })
  it('refuses another reason, and more than two hours', () => {
    assert.match(ack('waiting'), /must be "reader is reading acme\/app#7"/)
    assert.match(ack(readerAckReason('acme/app#8')), /must be/)
    assert.match(ack(readerAckReason('acme/app#7'), '3h'), /at most 2 hours/)
    assert.match(ack(readerAckReason('acme/app#7'), '2d'), /at most 2 hours/)
  })
})
