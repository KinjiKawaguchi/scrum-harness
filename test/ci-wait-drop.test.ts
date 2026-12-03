import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ackCommand } from '../src/cli-commands.ts'
import { dispatchDue } from '../src/dispatch/due.ts'
import { dropFinishedCiAcks } from '../src/dispatch/ci-wait-drop.ts'
import type { Snapshot } from '../src/board/types.ts'
import type { Ack } from '../src/findings/acks.ts'
import { paths, readJson, writeJson, type Paths } from '../src/store.ts'
import type { MemberState } from '../src/team/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config, issue, NOW } from './helpers.ts'

const minutesLater = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString()
const ackOf = (subject: string, waitsOn: string, overrides: Partial<Ack> = {}): Ack => ({ rule: 'T-IDLE', subject, reason: `Waiting on CI ${waitsOn.split('/')[1]}`, at: NOW.toISOString(), until: minutesLater(60), waitsOn, ...overrides })
const snapshotOf = (...items: ReturnType<typeof issue>[]): Snapshot => ({ fetchedAt: NOW.toISOString(), items, openIssues: [] })

describe('the acknowledgement of a member that waits on checks', () => {
  let p: Paths
  let reads: string[]
  const ports = (answer: 'finished' | 'running' | null) => fakePorts({ code: { ...fakePorts().code, checksFinished: (repo, number) => (reads.push(`${repo}#${number}`), answer) } })
  const keep = (...acks: Ack[]): void => {
    mkdirSync(p.dir, { recursive: true })
    ackCommand(p, ['T-IDLE', 'Other'], { for: '1h', reason: "Waiting for the owner's answer" }, config, NOW)
    writeAcks(acks)
  }
  const writeAcks = (acks: readonly Ack[]): void => {
    const others = readJson<readonly Ack[]>(p.acks, []).filter((ack) => ack.subject === 'Other')
    writeJson(p.acks, [...others, ...acks])
  }
  const subjects = (): string[] => readJson<readonly Ack[]>(p.acks, []).map((ack) => ack.subject).toSorted()
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-ci-wait-')))
    reads = []
  })

  it('is recorded with the pull request it waits on, by `scrum ack`', () => {
    const text = ackCommand(p, ['T-IDLE', 'AliceBot'], { for: '1h', reason: 'Waiting on CI app#12' }, config, NOW)
    assert.match(text, /^Acknowledged: T-IDLE AliceBot/)
    assert.equal(readJson<readonly Ack[]>(p.acks, [])[0]?.waitsOn, 'example-org/app#12')
    assert.match(ackCommand(p, ['T-IDLE', 'AliceBot'], { for: '1h', reason: 'Waiting on CI nowhere#12' }, config, NOW), /must name a pull request of a repository of the configuration/)
  })

  it('stops hand-over like the other reasons, and no longer once it is dropped', () => {
    const enabled = { ...config, dispatch: { enabled: true, baseBranch: 'develop', skipLabels: [], utcOffset: '+09:00', notes: [] } }
    const idle: MemberState = { name: 'SWE1', state: 'idle', since: new Date(NOW.getTime() - 600_000).toISOString() }
    const ack = ackOf('SWE1', 'example-org/app#12')
    assert.deepEqual(dispatchDue(idle, [ack], [], enabled, NOW), { isDue: false, reason: 'accepted' })
    keep(ack)
    dropFinishedCiAcks(p, ports('finished'), null, NOW)
    assert.deepEqual(dispatchDue(idle, readJson<readonly Ack[]>(p.acks, []), [], enabled, NOW), { isDue: true })
  })

  it('is dropped when the checks have finished, with a line saying so, and the other acknowledgements stay', () => {
    keep(ackOf('AliceBot', 'example-org/app#12'))
    const lines = dropFinishedCiAcks(p, ports('finished'), null, NOW)
    assert.deepEqual(lines, ['AliceBot: the wait on example-org/app#12 is over (its checks have finished), so its acknowledgement is dropped'])
    assert.deepEqual(subjects(), ['Other'])
  })

  it('stays while the checks run, and when they cannot be read (it ends at its deadline)', () => {
    keep(ackOf('AliceBot', 'example-org/app#12'))
    assert.deepEqual(dropFinishedCiAcks(p, ports('running'), null, NOW), [])
    assert.deepEqual(dropFinishedCiAcks(p, ports(null), null, NOW), [])
    assert.deepEqual(subjects(), ['AliceBot', 'Other'])
  })

  it('is dropped without a read when the board copy shows the pull request closed or merged', () => {
    keep(ackOf('AliceBot', 'example-org/app#12'), ackOf('BobBot', 'example-org/app#13'))
    const closed = issue(12, { kind: 'pr', state: 'MERGED', repo: 'example-org/app' })
    const open = issue(13, { kind: 'pr', state: 'OPEN', repo: 'example-org/app' })
    const lines = dropFinishedCiAcks(p, ports('running'), snapshotOf(closed, open), NOW)
    assert.deepEqual(lines, ['AliceBot: the wait on example-org/app#12 is over (the pull request is merged), so its acknowledgement is dropped'])
    assert.deepEqual(reads, ['example-org/app#13'])
  })

  it('reads a pull request once however many members wait on it, and never one whose acknowledgement has ended', () => {
    keep(ackOf('AliceBot', 'example-org/app#12'), ackOf('BobBot', 'example-org/app#12'), ackOf('CarolBot', 'example-org/app#14', { until: new Date(NOW.getTime() - 1).toISOString() }))
    dropFinishedCiAcks(p, ports('finished'), null, NOW)
    assert.deepEqual(reads, ['example-org/app#12'])
    assert.deepEqual(subjects(), ['CarolBot', 'Other'])
  })

  it('reads nothing when no acknowledgement waits on a pull request', () => {
    keep()
    assert.deepEqual(dropFinishedCiAcks(p, ports('finished'), null, NOW), [])
    assert.deepEqual(reads, [])
  })

  it('does nothing for a port that cannot read checks', () => {
    keep(ackOf('AliceBot', 'example-org/app#12'))
    const { checksFinished: _unused, ...code } = fakePorts().code
    assert.deepEqual(dropFinishedCiAcks(p, fakePorts({ code }), null, NOW), [])
    assert.deepEqual(subjects(), ['AliceBot', 'Other'])
  })
})
