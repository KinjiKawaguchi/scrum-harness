import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claimedLeftOut, claimsOf, CUT_NOTE, lintHeldElsewhere } from '../src/board/held-elsewhere.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { lintBoard } from '../src/board/rules.ts'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { PROOF_DOMAIN } from '../src/agency-runtime/node-proof.ts'
import { elsewhereOf, MAX_ELSEWHERE, noteTicketsElsewhere, readTicketsElsewhere, type TicketElsewhere } from '../src/agency-runtime/tickets-elsewhere.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { canonicalJson } from '../src/talk/canonical.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { ed25519Signer, type Signer } from './talk-fixture.ts'

const minutesAgo = (minutes: number): string => `${new Date(NOW.getTime() - minutes * 60_000).toISOString().slice(0, 19)}Z`
const CLAIM: TicketElsewhere = { team: 'side-team', ticket: 'app#5', asOf: minutesAgo(5) }
const doing = (number: number, overrides: Partial<Parameters<typeof issue>[1]> = {}) => issue(number, { status: 'In Progress', ...overrides })

describe('the list of tickets other teams hold, as the node hands it', () => {
  it('keeps the entries of the shape, each team\'s ticket once, and leaves the rest out', () => {
    const read = elsewhereOf([CLAIM, CLAIM, { ...CLAIM, team: 'other-team' }, { ...CLAIM, ticket: 'app#0' }, { ...CLAIM, ticket: 'no number' }, { ...CLAIM, team: 'Not A Team' }, { ...CLAIM, asOf: 'yesterday' }, { ...CLAIM, ticket: 'app#9', extra: 1 }, 'x', null])
    assert.deepEqual(read?.entries, [CLAIM, { ...CLAIM, team: 'other-team' }])
    assert.equal(read?.isPartial, false)
  })

  it('is no list when it is not an array', () => {
    for (const raw of [undefined, null, 'x', 3, { team: 'a' }]) assert.equal(elsewhereOf(raw), null)
  })

  it('takes a list as long as the node\'s limit as a part of what is held, and reads no entry past the limit', () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...CLAIM, ticket: `app#${index + 1}` }))
    assert.equal(elsewhereOf(many(MAX_ELSEWHERE - 1))?.isPartial, false)
    assert.equal(elsewhereOf(many(MAX_ELSEWHERE))?.isPartial, true)
    assert.equal(elsewhereOf(many(MAX_ELSEWHERE + 20))?.entries.length, MAX_ELSEWHERE)
  })
})

describe('what a view call leaves of the list', () => {
  let p: Paths
  const note = (call: object, trust: 'proven' | 'unauthenticated' | 'refused' = 'unauthenticated', at: Date = NOW) => noteTicketsElsewhere(call, { p, now: at }, trust)

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-elsewhere-')))
  })

  it('keeps the list a call hands, and marks it unauthenticated when nothing was proved', () => {
    note({ ticketsElsewhere: [CLAIM] })
    const kept = readTicketsElsewhere(p, NOW)
    assert.deepEqual(kept?.entries, [CLAIM])
    assert.equal(kept?.isAuthenticated, false)
    assert.equal(kept?.isPartial, false)
    note({ ticketsElsewhere: [CLAIM] }, 'proven')
    assert.equal(readTicketsElsewhere(p, NOW)?.isAuthenticated, true)
  })

  it('empties what was kept when a call hands none, since the node leaves the member out when no live agent of another team holds a ticket', () => {
    note({ ticketsElsewhere: [CLAIM] })
    note({})
    assert.deepEqual(readTicketsElsewhere(p, NOW)?.entries, [])
  })

  it('changes nothing for a call whose proof did not stand, and nothing for a member that is not a list', () => {
    note({ ticketsElsewhere: [CLAIM] })
    note({}, 'refused')
    note({ ticketsElsewhere: [] }, 'refused')
    note({ ticketsElsewhere: 'x' })
    assert.deepEqual(readTicketsElsewhere(p, NOW)?.entries, [CLAIM])
  })

  it('keeps nothing when no call was noted, and counts what was kept only for two hours', () => {
    assert.equal(readTicketsElsewhere(p, NOW), null)
    note({ ticketsElsewhere: [CLAIM] })
    assert.notEqual(readTicketsElsewhere(p, new Date(NOW.getTime() + 119 * 60_000)), null)
    assert.equal(readTicketsElsewhere(p, new Date(NOW.getTime() + 121 * 60_000)), null)
  })

  it('remembers that the list was a part', () => {
    note({ ticketsElsewhere: Array.from({ length: MAX_ELSEWHERE }, (_, index) => ({ ...CLAIM, ticket: `app#${index + 1}` })) })
    assert.equal(readTicketsElsewhere(p, NOW)?.isPartial, true)
  })
})

describe('the runtime\'s calls that carry the list', () => {
  let p: Paths
  const run = (input: object, setting: Config = base) => runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...input }), { p, config: setting, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-elsewhere-run-')))
  })

  it('lists the feature in describe, and keeps the list a view call hands', () => {
    const features = (JSON.parse(run({ op: 'describe' }).stdout) as { result: { features: string[] } }).result.features
    assert.ok(features.includes('ticketsElsewhere'))
    run({ op: 'view', ticketsElsewhere: [CLAIM] })
    assert.deepEqual(readTicketsElsewhere(p, NOW)?.entries, [CLAIM])
  })

  it('keeps nothing from a call that is not a view', () => {
    run({ op: 'describe', ticketsElsewhere: [CLAIM] })
    assert.equal(existsSync(p.ticketsElsewhere), false)
  })

  it('keeps nothing from a call whose proof is asked for and does not stand, and keeps the list a proved call hands', () => {
    const node: Signer = ed25519Signer()
    const setting = { ...base, runtime: parseRuntime({ nodeProof: { mode: 'require', key: node.publicKey } }) } as Config
    const body = { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', ticketsElsewhere: [CLAIM] }
    const at = `${NOW.toISOString().slice(0, 19)}Z`
    const id = randomBytes(16).toString('hex')
    const sig = node.sign(`${PROOF_DOMAIN}\n${at}\n${id}\n${createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex')}`)
    runRuntime(JSON.stringify(body), { p, config: setting, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    assert.equal(readTicketsElsewhere(p, NOW), null)
    runRuntime(JSON.stringify({ ...body, proof: { at, id, sig } }), { p, config: setting, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    assert.equal(readTicketsElsewhere(p, NOW)?.isAuthenticated, true)
  })
})

describe('the claims that count', () => {
  const kept = (entries: readonly TicketElsewhere[], extra: object = {}) => ({ receivedAt: NOW.toISOString(), entries, isPartial: false, isAuthenticated: true, ...extra })

  it('counts an entry for an hour after the time the node says it read the view, and several teams for one item', () => {
    const claims = claimsOf(kept([CLAIM, { ...CLAIM, team: 'third-team' }, { ...CLAIM, ticket: 'app#6', asOf: minutesAgo(61) }, { ...CLAIM, ticket: 'app#7', asOf: minutesAgo(60) }]), NOW)
    assert.deepEqual([...(claims?.claims.keys() ?? [])], ['app#5', 'app#7'])
    assert.deepEqual(claims?.claims.get('app#5')?.map((claim) => claim.team), ['side-team', 'third-team'])
  })

  it('is nothing when nothing was kept', () => {
    assert.equal(claimsOf(null, NOW), null)
  })
})

describe('an In Progress item that another team says it holds', () => {
  const elsewhere = claimsOf({ receivedAt: NOW.toISOString(), entries: [CLAIM], isPartial: false, isAuthenticated: true }, NOW)
  const board = snapshot([doing(5), doing(6), doing(7, { assignee: 'SWE1' }), doing(5, { repo: 'example-org/app-mobile' })])
  const rulesOf = (held: ReadonlySet<string>) => lintBoard(board, base, NOW, held).map((one) => `${one.rule} ${one.subject}`)

  it('leaves an item no member is assigned to out of the rule about the assignee, and does not leave out the item that is not claimed', () => {
    const held = claimedLeftOut(board, base, elsewhere)
    assert.deepEqual([...held], ['app#5'])
    assert.deepEqual(rulesOf(held).filter((rule) => rule.startsWith('B-DOING-NO-ASSIGNEE')), ['B-DOING-NO-ASSIGNEE app#6', 'B-DOING-NO-ASSIGNEE app-mobile#5'])
    assert.deepEqual(rulesOf(new Set()).filter((rule) => rule.startsWith('B-DOING-NO-ASSIGNEE')).length, 3)
  })

  it('never leaves out an item that has an assignee, a member or not, or an item that is not In Progress or not open', () => {
    const own = snapshot([doing(5, { assignee: 'SWE1' }), doing(6, { assignee: 'some-login' }), issue(5, { repo: 'example-org/app-mobile', status: 'Next' }), doing(5, { repo: 'example-org/web', state: 'CLOSED' })])
    assert.deepEqual([...claimedLeftOut(own, base, claimsOf({ receivedAt: NOW.toISOString(), entries: [CLAIM, { ...CLAIM, ticket: 'app#6' }, { ...CLAIM, ticket: 'app-mobile#5' }, { ...CLAIM, ticket: 'web#5' }], isPartial: false, isAuthenticated: true }, NOW))], [])
  })

  it('names the team and the time in a low finding of its own, for an item with no assignee only', () => {
    const [finding, ...rest] = lintHeldElsewhere(board, base, elsewhere)
    assert.equal(rest.length, 0)
    assert.equal(finding?.rule, 'B-DOING-HELD-ELSEWHERE')
    assert.equal(finding?.subject, 'app#5')
    assert.equal(finding?.severity, 'low')
    assert.match(finding?.message ?? '', /a live agent of side-team \(as of 2026-10-08T05:55Z\) says it holds it/)
    assert.doesNotMatch(finding?.message ?? '', /did not vouch/)
  })

  it('names every team that claims it, and says when the node\'s word was not proved', () => {
    const two = claimsOf({ receivedAt: NOW.toISOString(), entries: [CLAIM, { ...CLAIM, team: 'third-team' }], isPartial: false, isAuthenticated: false }, NOW)
    const message = lintHeldElsewhere(board, base, two)[0]?.message ?? ''
    assert.match(message, /side-team \(as of [^)]*\), third-team \(as of/)
    assert.match(message, /the node did not vouch for in the call/)
    assert.match(message, /word of those teams' runtimes/)
    assert.match(lintHeldElsewhere(board, base, elsewhere)[0]?.message ?? '', /word of that team's runtime/)
  })

  it('says nothing when there are no claims, and nothing of an item that has an assignee', () => {
    assert.deepEqual(lintHeldElsewhere(board, base, null), [])
    assert.deepEqual(lintHeldElsewhere(snapshot([doing(5, { assignee: 'SWE1' })]), base, elsewhere), [])
    assert.deepEqual(lintHeldElsewhere(board, base, claimsOf({ receivedAt: NOW.toISOString(), entries: [{ ...CLAIM, asOf: minutesAgo(90) }], isPartial: false, isAuthenticated: true }, NOW)), [])
  })

  it('has CUT_NOTE say that another team may hold an item when the list was cut', () => {
    assert.match(CUT_NOTE, /cut at its limit/)
    assert.match(CUT_NOTE, /another team may hold it/)
  })
})

describe('the list in the findings of a team', () => {
  const kept = (entries: readonly TicketElsewhere[], extra: object = {}) => ({ receivedAt: NOW.toISOString(), entries, isPartial: false, isAuthenticated: true, ...extra })
  const findingsOf = (entries: readonly TicketElsewhere[], extra: object = {}, items = [doing(5), doing(6)]) => {
    const context = { snapshot: snapshot(items), members: [], acks: [], config: base, now: NOW, ticketsElsewhere: claimsOf(kept(entries, extra), NOW) } as unknown as Parameters<typeof lintAll>[0]
    return lintAll(context).active
  }
  const rules = (found: ReturnType<typeof findingsOf>): string[] => found.map((one) => `${one.rule} ${one.subject}`)

  it('replaces the finding about the assignee of a claimed item with the finding that names the team, and leaves the other item as it was', () => {
    assert.deepEqual(rules(findingsOf([CLAIM])).filter((one) => one.startsWith('B-DOING')), ['B-DOING-NO-ASSIGNEE app#6', 'B-DOING-HELD-ELSEWHERE app#5'])
    assert.deepEqual(rules(findingsOf([])).filter((one) => one.startsWith('B-DOING')), ['B-DOING-NO-ASSIGNEE app#5', 'B-DOING-NO-ASSIGNEE app#6'])
  })

  it('never lets a claim reach an item a member of this team is assigned to', () => {
    const found = rules(findingsOf([CLAIM], {}, [doing(5, { assignee: 'SWE1' })]))
    assert.equal(found.some((one) => one.startsWith('B-DOING-HELD-ELSEWHERE')), false)
  })

  it('says on the finding of an unclaimed item that the list may have been cut, and not when it was whole', () => {
    const cut = findingsOf([CLAIM], { isPartial: true }).find((one) => one.rule === 'B-DOING-NO-ASSIGNEE')
    assert.ok(cut?.message.endsWith(CUT_NOTE))
    assert.equal(findingsOf([CLAIM]).find((one) => one.rule === 'B-DOING-NO-ASSIGNEE')?.message.includes('was cut'), false)
  })

  it('stays as it was when the node handed no list', () => {
    const context = { snapshot: snapshot([doing(5)]), members: [], acks: [], config: base, now: NOW } as unknown as Parameters<typeof lintAll>[0]
    const found = lintAll(context).active.map((one) => `${one.rule} ${one.subject}`).filter((one) => one.startsWith('B-DOING'))
    assert.deepEqual(found, ['B-DOING-NO-ASSIGNEE app#5'])
  })

  it('gives no finding for an item a running session already accounts for, or one of an author the rules leave out, or one the lead\'s board names twice', () => {
    const lintWith = (items: ReturnType<typeof doing>[], extra: object = {}) => lintAll({ snapshot: snapshot(items), members: [], acks: [], config: base, now: NOW, ticketsElsewhere: claimsOf(kept([CLAIM]), NOW), ...extra } as unknown as Parameters<typeof lintAll>[0]).active.map((one) => `${one.rule} ${one.subject}`)
    assert.deepEqual(lintWith([doing(5)], { remoteHeld: ['app#5'] }).filter((one) => one.startsWith('B-DOING')), [])
    assert.deepEqual(lintWith([doing(5, { author: 'external-dev' })]).filter((one) => one.startsWith('B-DOING')), [])
    assert.deepEqual(lintHeldElsewhere(snapshot([doing(5)]), base, claimsOf(kept([CLAIM]), NOW), new Set(['app#5'])), [])
  })

  it('does not let a claim reach an item of another repository that has the same short name, or take it out of the count of what a person holds', () => {
    const items = [doing(5), doing(5, { repo: 'other-org/app', assignee: 'SWE1' }), doing(6, { assignee: 'SWE1' })]
    const found = lintAll({ snapshot: snapshot(items), members: [], acks: [], config: base, now: NOW, ticketsElsewhere: claimsOf(kept([CLAIM]), NOW) } as unknown as Parameters<typeof lintAll>[0]).active.map((one) => one.rule)
    assert.ok(found.includes('B-DOING-MANY'), 'SWE1 still holds two')
    assert.ok(found.includes('B-DOING-NO-ASSIGNEE'), 'the claim names the short name only, which two repositories share')
    assert.equal(found.includes('B-DOING-HELD-ELSEWHERE'), false)
  })

  it('does not apply a claim either when the team\'s repositories share the short name, whatever is on the board now', () => {
    const shared = { ...base, repos: ['example-org/app', 'other-org/app'] }
    assert.deepEqual(lintHeldElsewhere(snapshot([doing(5)]), shared, claimsOf(kept([CLAIM]), NOW)), [])
    assert.equal(lintHeldElsewhere(snapshot([doing(5)]), base, claimsOf(kept([CLAIM]), NOW)).length, 1)
  })
})

describe('from the node\'s view call to the findings', () => {
  it('keeps what the node handed and raises the finding that names the team', () => {
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-elsewhere-end-')))
    saveSnapshot(p, snapshot([doing(5), doing(6)]))
    runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'view', ticketsElsewhere: [CLAIM] }), { p, config: base, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
    const found = lintAll(loadContext(p, base, NOW, fakePorts().sessions)).active.map((one) => `${one.rule} ${one.subject}`).filter((one) => one.startsWith('B-DOING'))
    assert.deepEqual(found, ['B-DOING-NO-ASSIGNEE app#6', 'B-DOING-HELD-ELSEWHERE app#5'])
  })
})
