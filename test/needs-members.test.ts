import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { belowOf, lintChildNeedsMembers, MAX_NEEDING, needsMembersOf, readNeedsBelow } from '../src/agency-runtime/needs-members.ts'
import { PROOF_DOMAIN } from '../src/agency-runtime/node-proof.ts'
import { paths, type Paths } from '../src/store.ts'
import type { ReadySince } from '../src/team/staffing.ts'
import { EVERY_ISSUE } from '../src/tickets/scope.ts'
import type { MemberState } from '../src/team/types.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { ed25519Signer, type Signer } from './talk-fixture.ts'

const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
const ready = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { status: 'Next', priority: 'high', ...overrides })
const config = parseConfig({ ...base, techlead: 'Lead', members: [], orgUnit: 'epic-app' }) as Config
const busy = (name: string): MemberState => ({ name, state: 'busy', since: hoursAgo(2) })
const AS_OF = '2026-12-20T09:00:00Z'
const BELOW = { team: 'side-team', label: 'Side Team', since: '2026-12-19T08:00:00Z', count: 2, longestWaitedHours: 25, asOf: AS_OF }

describe('what this team says of its own ready work that waits', () => {
  it('lists the issues that waited staffing.waitHours, the longest first, and the time the oldest was first seen ready', () => {
    const seen: ReadySince = { 'app#12': hoursAgo(26), 'app#13': hoursAgo(40), 'app#14': hoursAgo(3) }
    const needs = needsMembersOf(snapshot([ready(12), ready(13, { priority: 'medium' }), ready(14)]), [], config, EVERY_ISSUE, seen, NOW)
    assert.deepEqual(needs, {
      since: hoursAgo(40),
      issues: [
        { ref: 'app#13', priority: 'medium', waitedHours: 40 },
        { ref: 'app#12', priority: 'high', waitedHours: 26 },
      ],
    })
  })

  it('says nothing when the work has not waited long enough, when a member is idle, or when there is none', () => {
    const seen: ReadySince = { 'app#12': hoursAgo(26) }
    assert.equal(needsMembersOf(snapshot([ready(12)]), [], config, EVERY_ISSUE, { 'app#12': hoursAgo(3) }, NOW), null)
    assert.equal(needsMembersOf(snapshot([]), [], config, EVERY_ISSUE, {}, NOW), null)
    const withMember = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'] }) as Config
    assert.equal(needsMembersOf(snapshot([ready(12)]), [{ name: 'Alice', state: 'idle', since: hoursAgo(2) }], withMember, EVERY_ISSUE, seen, NOW), null)
    assert.notEqual(needsMembersOf(snapshot([ready(12)]), [busy('Alice')], withMember, EVERY_ISSUE, seen, NOW), null)
  })

  it('names at most MAX_NEEDING issues', () => {
    const numbers = Array.from({ length: MAX_NEEDING + 20 }, (_, index) => index + 1)
    const seen: ReadySince = Object.fromEntries(numbers.map((number) => [`app#${number}`, hoursAgo(30)]))
    assert.equal(needsMembersOf(snapshot(numbers.map((number) => ready(number))), [], config, EVERY_ISSUE, seen, NOW)?.issues.length, MAX_NEEDING)
  })
})

describe('the view call and what the node hands of the teams below', () => {
  let p: Paths
  const run = (input: object, runtime?: Config) => runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...input }), { p, config: runtime ?? config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const viewOf = (input: object = {}): Record<string, unknown> => (JSON.parse(run({ op: 'view', ...input }).stdout) as { result: Record<string, unknown> }).result

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-needs-members-')))
    saveSnapshot(p, snapshot([ready(12)]))
  })

  it('lists both features in describe', () => {
    const features = (JSON.parse(run({ op: 'describe' }).stdout) as { result: { features: string[] } }).result.features
    assert.ok(features.includes('needsMembers') && features.includes('needsMembersBelow'))
  })

  it('carries needsMembers in the view once ready work has waited, and leaves the key out before', () => {
    assert.equal('needsMembers' in viewOf(), false)
    writeFileSync(p.readySince, JSON.stringify({ 'app#12': hoursAgo(30) }))
    assert.deepEqual(viewOf().needsMembers, { since: hoursAgo(30), issues: [{ ref: 'app#12', priority: 'high', waitedHours: 30 }] })
  })

  it('keeps the teams a view call handed, replaces them with the next call, and empties them when a call hands none', () => {
    run({ op: 'view', needsMembersBelow: [BELOW] })
    assert.deepEqual(readNeedsBelow(p, NOW)?.entries, [BELOW])
    run({ op: 'view', needsMembersBelow: [{ ...BELOW, team: 'other-team', label: 'Other' }] })
    assert.deepEqual(readNeedsBelow(p, NOW)?.entries.map((one) => one.team), ['other-team'])
    run({ op: 'view' })
    assert.deepEqual(readNeedsBelow(p, NOW)?.entries, [])
    run({ op: 'view', needsMembersBelow: 'not a list' })
    assert.deepEqual(readNeedsBelow(p, NOW)?.entries, [])
  })

  it('does not count a list when the node is too long silent', () => {
    run({ op: 'view', needsMembersBelow: [BELOW] })
    assert.ok(readNeedsBelow(p, new Date(NOW.getTime() + 119 * 60_000)) !== null)
    assert.equal(readNeedsBelow(p, new Date(NOW.getTime() + 121 * 60_000)), null)
  })

  it('leaves out an entry that is not of the shape, and a team named twice', () => {
    const bad = [
      { ...BELOW, count: 0 },
      { ...BELOW, count: 1.5 },
      { ...BELOW, team: 'Not An Id' },
      { ...BELOW, label: 'line\nbreak' },
      { ...BELOW, since: 'yesterday' },
      { ...BELOW, asOf: '2026-02-30T00:00:00Z' },
      { ...BELOW, longestWaitedHours: -1 },
      { ...BELOW, issues: ['app#1'] },
      { team: BELOW.team },
      'x',
    ]
    assert.deepEqual(belowOf([...bad, BELOW, { ...BELOW, count: 9 }]), [BELOW])
    assert.equal(belowOf({ team: 'a' }), null)
  })
})

describe('the node\'s proof on a view call that hands the teams below', () => {
  let p: Paths
  let node: Signer
  const configOf = (mode: unknown): Config => ({ ...base, runtime: parseRuntime({ nodeProof: { mode, key: node.publicKey } }) } as Config)
  const BODY = { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', needsMembersBelow: [BELOW] }
  const signed = (body: Record<string, unknown>, by: Signer = node): string => {
    const at = `${NOW.toISOString().slice(0, 19)}Z`
    const id = randomBytes(16).toString('hex')
    const sig = by.sign(`${PROOF_DOMAIN}\n${at}\n${id}\n${createHash('sha256').update(canonicalJson(BODY), 'utf8').digest('hex')}`)
    return JSON.stringify({ ...body, proof: { at, id, sig } })
  }
  const run = (input: string, setting: Config) => runRuntime(input, { p, config: setting, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-needs-proof-')))
    node = ed25519Signer()
  })

  it('keeps a list the node proved, as authenticated', () => {
    run(signed(BODY), configOf('require'))
    const kept = readNeedsBelow(p, NOW)
    assert.equal(kept?.entries.length, 1)
    assert.equal(kept?.isAuthenticated, true)
  })

  it('keeps nothing from a call with no proof, another key, or a body changed after it was proved, when the setting is warn or require', () => {
    const changed = { ...BODY, needsMembersBelow: [{ ...BELOW, count: 99 }] }
    for (const mode of ['warn', 'require']) {
      for (const input of [JSON.stringify(BODY), signed(BODY, ed25519Signer()), signed(changed)]) {
        run(input, configOf(mode))
        assert.equal(readNeedsBelow(p, NOW), null, `${mode} ${input}`)
      }
    }
  })

  it('keeps the list, marked unauthenticated, when nothing can be checked', () => {
    run(JSON.stringify(BODY), configOf('off'))
    assert.equal(readNeedsBelow(p, NOW)?.isAuthenticated, false)
  })
})

describe('T-CHILD-NEEDS-MEMBERS', () => {
  const kept = { receivedAt: NOW.toISOString(), entries: [BELOW], isAuthenticated: true }

  it('is raised for each team below, with the count, the wait and as of when, and names no issue', () => {
    const [finding, ...rest] = lintChildNeedsMembers({ ...kept, entries: [BELOW, { ...BELOW, team: 'other-team', label: 'Other', count: 1 }] })
    assert.equal(rest.length, 1)
    assert.equal(finding?.rule, 'T-CHILD-NEEDS-MEMBERS')
    assert.equal(finding?.subject, 'side-team')
    assert.equal(finding?.severity, 'medium')
    assert.match(finding?.message ?? '', /^Side Team \(side-team\), a team below this one, has 2 ready, prioritized issues waiting unassigned since 2026-12-19T08:00Z, the longest 25 hours, and no member of it is idle\. As of 2026-12-20T09:00:00Z/)
    assert.doesNotMatch(finding?.message ?? '', /#\d/)
  })

  it('is not raised when nothing is kept, and says when the node\'s word is not authenticated', () => {
    assert.deepEqual(lintChildNeedsMembers(null), [])
    assert.deepEqual(lintChildNeedsMembers({ ...kept, entries: [] }), [])
    assert.match(lintChildNeedsMembers({ ...kept, isAuthenticated: false })[0]?.message ?? '', /Unauthenticated: runtime\.nodeProof is off/)
  })

  it('says one issue, not issues, for a count of one', () => {
    assert.match(lintChildNeedsMembers({ ...kept, entries: [{ ...BELOW, count: 1 }] })[0]?.message ?? '', /has 1 ready, prioritized issue waiting/)
  })
})
