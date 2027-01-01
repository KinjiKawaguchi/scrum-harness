import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closesOf, githubReaderGate, isPassFor, requiresReader } from '../src/adapters/github/reader-gate.ts'
import { ackCommand } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { CheckAt, OpenPull, ReaderGate } from '../src/ports/reader-gate.ts'
import { parseReaderGate } from '../src/readergate/config.ts'
import { ISSUE_USE_MS, isFresh, readReaderRecord, refreshReaderGate } from '../src/readergate/record.ts'
import { lintReaderWaits, readerAckReason } from '../src/readergate/rules.ts'
import { paths } from '../src/store.ts'
import { config as baseConfig } from './agency-runtime-board.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'

const iso = (minutesAgo: number): string => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString()
const gate = { repos: ['acme/app'], readers: ['bob', 'carol'], check: 'pr-result', minutes: 30, everyMinutes: 10, stuckMinutes: 60 }
const gated: Config = { ...baseConfig, readerGate: gate } as unknown as Config
const HEAD = 'a'.repeat(40)
const pull = (extra: Partial<OpenPull> = {}): OpenPull => ({ number: 7, title: 'feat: a thing', url: 'https://example.test/pull/7', headSha: HEAD, isDraft: false, labels: [], closes: [3], ...extra })

describe('parseReaderGate', () => {
  it('takes the repositories and the readers, and fills the rest', () => {
    assert.deepEqual(parseReaderGate({ repos: ['acme/app'], readers: ['bob', 'carol'] }), gate)
    assert.deepEqual(parseReaderGate({ repos: ['acme/app'], readers: ['bob'], check: 'ci', minutes: 10, everyMinutes: 5 }), { ...gate, readers: ['bob'], check: 'ci', minutes: 10, everyMinutes: 5 })
  })
  it('refuses an unknown key, no repository or reader, a bad name, and a time of the wrong kind', () => {
    for (const bad of [{ repos: ['acme/app'], readers: ['bob'], extra: 1 }, { repos: [], readers: ['bob'] }, { repos: ['app'], readers: ['bob'] }, { repos: ['acme/app'] }, { repos: ['acme/app'], reader: 'bob' }, { repos: ['acme/app'], readers: [] }, { repos: ['acme/app'], readers: 'bob' }, { repos: ['acme/app'], readers: ['b ob'] }, { repos: ['acme/app'], readers: ['bob'], minutes: 0 }, { repos: ['acme/app'], readers: ['bob'], everyMinutes: 1.5 }, { repos: ['acme/app'], readers: ['bob'], everyMinutes: 0 }, 'bob', null]) {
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

describe('the PASS line, the issue body and the closing words', () => {
  it('counts a PASS line of any one reader for this head, whole or as 7 or more characters of it', () => {
    for (const reader of ['bob', 'carol']) assert.equal(isPassFor(`PASS (${reader}) at ${HEAD}`, ['bob', 'carol'], HEAD), true, reader)
    assert.equal(isPassFor(`PASS (bob) at ${HEAD.slice(0, 7)}\n\nread it`, ['bob', 'carol'], HEAD), true)
    assert.equal(isPassFor(`  PASS (carol) at ${HEAD.slice(0, 12)}`, ['bob', 'carol'], HEAD), true)
  })
  it('does not count another reader, another head, a short sha, a FAIL, a name that only starts like a reader, or a PASS that is not at the start', () => {
    assert.equal(isPassFor(`PASS (alice) at ${HEAD}`, ['bob', 'carol'], HEAD), false)
    assert.equal(isPassFor(`PASS (bob) at ${'b'.repeat(40)}`, ['bob'], HEAD), false)
    assert.equal(isPassFor(`PASS (bob) at ${HEAD.slice(0, 6)}`, ['bob'], HEAD), false)
    assert.equal(isPassFor(`FAIL (bob) at ${HEAD}`, ['bob'], HEAD), false)
    assert.equal(isPassFor(`I think PASS (bob) at ${HEAD}`, ['bob'], HEAD), false)
    assert.equal(isPassFor(`PASS (bobby) at ${HEAD}`, ['bob'], HEAD), false)
  })
  it('reads any reader named in a line of the issue with PASS', () => {
    assert.equal(requiresReader('Merge needs the PASS of bob.', ['bob', 'carol']), true)
    assert.equal(requiresReader('Merge needs the PASS of carol.', ['bob', 'carol']), true)
    assert.equal(requiresReader('Merge needs the PASS of alice.', ['bob', 'carol']), false)
    assert.equal(requiresReader('bob is on the team', ['bob']), false)
  })
  it('takes the issues a pull request says it closes, once each', () => {
    assert.deepEqual(closesOf('Why\n\nCloses #12\nfixes #3 and Resolved #4\nCloses #12'), [12, 3, 4])
    assert.deepEqual(closesOf('Part of #9'), [])
    assert.deepEqual(closesOf(null), [])
  })
})

describe('githubReaderGate, through the REST interface', () => {
  const rest = (calls: string[][]) => (args: readonly string[]): string => {
    calls.push([...args])
    const path = args[1] ?? ''
    if (path.startsWith('repos/acme/app/pulls?')) return [{ number: 7, title: 'feat: a thing', html_url: 'https://example.test/pull/7', draft: false, body: 'Closes #3', head: { sha: HEAD } }, { number: 8, title: 'x', html_url: 'u', draft: true, body: null, head: { sha: 'c'.repeat(40) } }].map((one) => JSON.stringify(one)).join('\n')
    if (path.includes('/check-runs')) return JSON.stringify({ check_runs: [{ status: 'completed', conclusion: 'success', completed_at: iso(45) }] })
    if (path === 'repos/acme/app/issues/3') return JSON.stringify({ body: 'Merge needs the PASS of bob.' })
    if (path.includes('/comments')) return `${JSON.stringify('hello')}\n${JSON.stringify(`PASS (carol) at ${HEAD}\n\nread`)}\n`
    throw new Error(`unexpected ${path}`)
  }

  it('reads the open pull requests, the check, the issue and the comments, each by one REST call and none by GraphQL', () => {
    const calls: string[][] = []
    const port = githubReaderGate(rest(calls))
    assert.deepEqual(port.openPulls('acme/app')?.map((one) => [one.number, one.headSha, one.isDraft, one.closes]), [[7, HEAD, false, [3]], [8, 'c'.repeat(40), true, []]])
    assert.deepEqual(port.checkAt('acme/app', HEAD, 'pr-result'), { result: 'success', finishedAt: iso(45) })
    assert.equal(port.issueNeedsReader('acme/app', 3, ['bob']), true)
    assert.equal(port.hasPass('acme/app', 7, ['bob', 'carol'], HEAD), true)
    assert.equal(port.hasPass('acme/app', 7, ['bob'], HEAD), false)
    assert.equal(port.hasLine('acme/app', 7, `PASS (carol) at ${HEAD}`), true)
    for (const other of [`PASS (carol) at ${HEAD} sig:x`, `PASS (carol) at ${HEAD.slice(0, 12)}`, 'read']) assert.equal(port.hasLine('acme/app', 7, other), false, other)
    assert.equal(calls.every((call) => call[0] === 'api' && !call.includes('graphql') && !call.includes('pr') && !call.includes('issue')), true)
  })
  it('reads every page of the open pull requests, and reads to null when an entry has no number or no head sha', () => {
    const lines = (count: number): string => Array.from({ length: count }, (_, at) => JSON.stringify({ number: at + 1, title: 't', html_url: 'u', draft: false, body: null, head: { sha: HEAD } })).join('\n')
    const calls: string[][] = []
    const port = githubReaderGate((args) => {
      calls.push([...args])
      return lines(130)
    })
    assert.equal(port.openPulls('acme/app')?.length, 130)
    assert.equal(calls[0]?.includes('--paginate'), true)
    assert.equal(githubReaderGate(() => `${lines(2)}\n${JSON.stringify({ title: 'no number', head: { sha: HEAD } })}`).openPulls('acme/app'), null)
    assert.equal(githubReaderGate(() => `${lines(2)}\n${JSON.stringify({ number: 9, title: 'no head' })}`).openPulls('acme/app'), null)
    assert.equal(githubReaderGate(() => `${lines(2)}\n${JSON.stringify({ number: 9, title: 'empty head', head: {} })}`).openPulls('acme/app'), null)
  })
  it('says pending, failure and none for a check that has not finished, failed, or is not there', () => {
    const answer = (check_runs: readonly object[]): CheckAt | null => githubReaderGate(() => JSON.stringify({ check_runs })).checkAt('acme/app', HEAD, 'pr-result')
    assert.deepEqual(answer([{ status: 'in_progress' }]), { result: 'pending', finishedAt: null })
    assert.deepEqual(answer([{ status: 'completed', conclusion: 'failure', completed_at: iso(1) }]), { result: 'failure', finishedAt: null })
    assert.deepEqual(answer([]), { result: 'none', finishedAt: null })
  })
  it('reads to null when gh fails or answers with something else', () => {
    const broken = githubReaderGate(() => { throw new Error('gh failed') })
    assert.deepEqual([broken.openPulls('a/b'), broken.checkAt('a/b', HEAD, 'c'), broken.issueNeedsReader('a/b', 1, ['x']), broken.hasPass('a/b', 1, ['x'], HEAD), broken.hasLine('a/b', 1, 'x')], [null, null, null, null, null])
    assert.equal(githubReaderGate(() => 'not json').openPulls('a/b'), null)
  })
})

describe('the refresh and the record', () => {
  type Spy = { readonly calls: string[]; readonly port: ReaderGate }
  const spy = (over: Partial<ReaderGate> = {}, pulls: readonly OpenPull[] = [pull()], check: CheckAt = { result: 'success', finishedAt: iso(45) }): Spy => {
    const calls: string[] = []
    const port: ReaderGate = {
      openPulls: () => { calls.push('pulls'); return pulls },
      checkAt: () => { calls.push('check'); return check },
      issueNeedsReader: () => { calls.push('issue'); return true },
      hasPass: () => { calls.push('pass'); return false },
      hasLine: () => { calls.push('line'); return false },
      ...over,
    }
    return { calls, port }
  }
  const state = () => paths(mkdtempSync(join(tmpdir(), 'scrum-reader-gate-'))).readerGate
  const refresh = (port: ReaderGate, path: string, now: Date = NOW, config: Config = gated) => refreshReaderGate(config, { ...fakePorts(), readerGate: port }, path, now)

  it('keeps a pull request that is open, not a draft, green, closing an issue that needs a reader, and has no PASS; counting from when the check finished', () => {
    const path = state()
    assert.equal(refresh(spy().port, path), null)
    assert.deepEqual(readReaderRecord(path)?.repos, { 'acme/app': { '7': { head: HEAD, since: iso(45), title: 'feat: a thing', url: 'https://example.test/pull/7' } } })
  })
  it('keeps all of the pull requests when more than 100 are open, and fails the read when an entry has no number', () => {
    const lines = (extra: readonly object[]): string => [...Array.from({ length: 101 }, (_, at) => ({ number: at + 1, title: 't', html_url: 'u', draft: false, body: 'Closes #3', head: { sha: HEAD } })), ...extra].map((one) => JSON.stringify(one)).join('\n')
    const host = (extra: readonly object[]) => githubReaderGate((args) => {
      const path = args[1] ?? ''
      if (path.startsWith('repos/acme/app/pulls?')) return lines(extra)
      if (path.includes('/check-runs')) return JSON.stringify({ check_runs: [{ status: 'completed', conclusion: 'success', completed_at: iso(45) }] })
      if (path === 'repos/acme/app/issues/3') return JSON.stringify({ body: 'Merge needs the PASS of bob.' })
      return ''
    })
    const path = state()
    assert.equal(refresh(host([]), path), null)
    assert.equal(Object.keys(readReaderRecord(path)?.repos['acme/app'] ?? {}).length, 101)
    const failed = state()
    assert.equal(typeof refresh(host([{ title: 'no number', head: { sha: HEAD } }]), failed), 'string')
    assert.deepEqual(readReaderRecord(failed)?.repos['acme/app'], {})
  })
  it('keeps nothing for a draft, a check that is not green, an issue that needs no reader, or a PASS of any reader for the head', () => {
    const none = (port: ReaderGate, pulls?: readonly OpenPull[]) => { const path = state(); refresh(port, path); return readReaderRecord(path)?.repos['acme/app'] }
    assert.deepEqual(none(spy({}, [pull({ isDraft: true })]).port), {})
    for (const result of ['pending', 'failure', 'none'] as const) assert.deepEqual(none(spy({}, [pull()], { result, finishedAt: null }).port), {}, result)
    assert.deepEqual(none(spy({ issueNeedsReader: () => false }).port), {})
    assert.deepEqual(none(spy({}, [pull({ closes: [] })]).port), {})
    assert.deepEqual(none(spy({ hasPass: () => true }).port), {})
  })
  it('keeps the time for the same head, and starts again for a new one', () => {
    const path = state()
    refresh(spy().port, path)
    refresh(spy({}, [pull()], { result: 'success', finishedAt: iso(5) }).port, path, new Date(NOW.getTime() + 11 * 60_000))
    assert.equal(readReaderRecord(path)?.repos['acme/app']?.['7']?.since, iso(45))
    refresh(spy({}, [pull({ headSha: 'b'.repeat(40) })], { result: 'success', finishedAt: iso(5) }).port, path, new Date(NOW.getTime() + 22 * 60_000))
    assert.equal(readReaderRecord(path)?.repos['acme/app']?.['7']?.since, iso(5))
  })

  it('does not read between two reads: within everyMinutes the last record is used, and after it the code host is read again', () => {
    const path = state()
    const first = spy()
    refresh(first.port, path)
    assert.deepEqual(first.calls, ['pulls', 'check', 'issue', 'pass'])
    const within = spy()
    assert.equal(refresh(within.port, path, new Date(NOW.getTime() + 9 * 60_000)), null)
    assert.deepEqual(within.calls, [])
    const after = spy()
    refresh(after.port, path, new Date(NOW.getTime() + 10 * 60_000))
    assert.equal(after.calls.includes('pulls'), true)
    assert.equal(isFresh(readReaderRecord(path), gate, new Date(NOW.getTime() + 15 * 60_000)), true)
    assert.equal(isFresh(readReaderRecord(path), gate, new Date(NOW.getTime() + 20 * 60_000)), false)
    assert.equal(isFresh(null, gate, NOW), false)
  })
  it('remembers what an issue body said, so that it is read again only after a while', () => {
    const path = state()
    refresh(spy().port, path)
    const soon = spy()
    refresh(soon.port, path, new Date(NOW.getTime() + 11 * 60_000))
    assert.equal(soon.calls.includes('issue'), false)
    const late = spy()
    refresh(late.port, path, new Date(NOW.getTime() + ISSUE_USE_MS + 60_000))
    assert.equal(late.calls.includes('issue'), true)
  })
  it('keeps what it had for a repository that cannot be read, says so, and tries again at the next refresh', () => {
    const path = state()
    refresh(spy().port, path)
    const broken = spy({ openPulls: () => null })
    assert.match(refresh(broken.port, path, new Date(NOW.getTime() + 11 * 60_000)) ?? '', /acme\/app could not be read/)
    assert.equal(readReaderRecord(path)?.repos['acme/app']?.['7']?.head, HEAD)
    const again = spy()
    refresh(again.port, path, new Date(NOW.getTime() + 12 * 60_000))
    assert.equal(again.calls.includes('pulls'), true, 'the next refresh reads again, since the last read was not whole')
  })
  it('does nothing when no gate is configured', () => {
    const path = state()
    const none = spy()
    assert.equal(refresh(none.port, path, NOW, baseConfig), null)
    assert.deepEqual(none.calls, [])
    assert.equal(readReaderRecord(path), null)
  })
})

describe('M-READER-WAITS', () => {
  const record = (minutesAgo: number, head = HEAD) => ({ at: iso(0), repos: { 'acme/app': { '7': { head, since: iso(minutesAgo), title: 'feat: a thing', url: 'u' } } } })

  it('shows a title of any length as one line of at most 100 characters, with its spaces folded', () => {
    const long = { at: iso(0), repos: { 'acme/app': { '7': { head: HEAD, since: iso(45), title: `${'x'.repeat(98)}  \n\n second`, url: 'u' } } } }
    assert.match(lintReaderWaits(long, gated, NOW)[0]?.message ?? '', new RegExp(`: ${'x'.repeat(98)} s$`))
  })
  it('shows no control character of a title', () => {
    const odd = { at: iso(0), repos: { 'acme/app': { '7': { head: HEAD, since: iso(45), title: 'a\u001b[2Kb\u0007c\u0085d', url: 'u' } } } }
    assert.match(lintReaderWaits(odd, gated, NOW)[0]?.message ?? '', /: a \[2Kb c d$/)
  })
  it('tells the lead of a pull request that has waited for the PASS for the minutes, naming the pull request, its head and the readers', () => {
    const [finding, ...rest] = lintReaderWaits(record(45), gated, NOW)
    assert.equal(rest.length, 0)
    assert.equal(finding?.rule, 'M-READER-WAITS')
    assert.equal(finding?.subject, 'acme/app#7')
    assert.equal(finding?.severity, 'medium')
    assert.match(finding?.message ?? '', /acme\/app#7 \(head aaaaaaaaaaaa\).*45 minutes.*PASS of bob or carol/)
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
  const ack = (reason: string, time = '2h') => ackCommand(paths(mkdtempSync(join(tmpdir(), 'scrum-reader-ack-'))), ['M-READER-WAITS', 'acme/app#7'], { reason, for: time }, gated, NOW)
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
