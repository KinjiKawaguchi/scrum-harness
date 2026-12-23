import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { tellTicketLeads } from '../src/otherteams/ticket-leads.ts'
import { lintAll, loadContext } from '../src/findings/lint.ts'
import type { AgentMessageOutcome, AgentMessageSend } from '../src/ports/index.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const config: Config = parseConfig({
  ...base,
  techlead: 'Lead',
  members: ['Alice'],
  orgUnit: 'app',
  otherTeams: { tell: true },
  runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
  launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: '/keys' } } } } },
}) as Config

const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString()
const items = [issue(100, { team: 'web', status: 'Next' }), issue(1, { team: null, epic: 'app#100', status: 'In Progress' }), issue(2, { team: null, status: 'In Progress' })]
const session = (number: number, over: Partial<TicketSession> = {}): TicketSession => ({ name: `app-${number}`, ticket: { repo: 'app', number }, branch: 'b', base: 'main', worktree: '/w', startedAt: ago(300), deadSince: ago(20), deadReason: 'refused', ...over })

let previous: string | undefined
let shared: string
let root: string
let own: Paths
let web: Paths
beforeEach(() => {
  previous = process.env.SCRUM_SHARED_DIR
  root = mkdtempSync(join(tmpdir(), 'scrum-ticket-leads-'))
  shared = join(root, 'shared')
  mkdirSync(shared, { recursive: true })
  process.env.SCRUM_SHARED_DIR = shared
  own = paths(join(root, 'own'))
  web = paths(join(root, 'web'))
  for (const p of [own, web]) mkdirSync(join(p.dir, 'cache'), { recursive: true })
  saveSnapshot(own, { ...snapshot(items), fetchedAt: NOW.toISOString() })
  writeJson(own.ticketSessions, [session(1), session(2)])
  writeScopes()
  seen('WebLead', 30)
})
afterEach(() => {
  if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
  else process.env.SCRUM_SHARED_DIR = previous
})

const record = (over: object) => ({ key: 'k', name: 'x', at: NOW.toISOString(), field: 'Team', value: 'web', adoptsUnassigned: false, lead: 'WebLead', unit: 'web-unit', teams: {}, ...over })
function writeScopes(webOver: object = {}): void {
  writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [own.dir]: record({ field: null, value: null, lead: 'Lead', unit: 'app' }), [web.dir]: record(webOver) } }))
}
function seen(name: string, minutesAgo: number): void {
  mkdirSync(dirname(web.memberStates), { recursive: true })
  writeFileSync(web.memberStates, `${JSON.stringify({ at: ago(minutesAgo), sessionId: `s-${name}`, name, state: 'busy' })}\n`)
}
function tell(sent: AgentMessageSend[], answer: () => AgentMessageOutcome = () => ({ kind: 'taken', id: 'm', state: 'delivered' }), cfg: Config = config, at: Date = NOW): string | null {
  const ports = fakePorts({ agentMessages: { send: (message) => (sent.push(message), answer()) } })
  return tellTicketLeads(own, cfg, ports, at, 'box-1', shared)
}

describe('the lead of the team a ticket is for is told of the findings of the ticket', () => {
  it('once, by an agent message to the lead the team\'s record names, in the unit the record names, and only of the tickets that are for that team', () => {
    const sent: AgentMessageSend[] = []
    assert.equal(tell(sent), null)
    assert.equal(sent.length, 1)
    assert.equal(sent[0]?.toTeam, 'web-unit')
    assert.equal(sent[0]?.to, 'WebLead')
    assert.match(sent[0]?.text ?? '', /tickets that are for team web/)
    assert.match(sent[0]?.text ?? '', /M-TICKET-DEAD app-1/)
    assert.doesNotMatch(sent[0]?.text ?? '', /app-2/)
  })

  it('also where the team that started the session reads its own part of the board: the Epic is found in the whole board the teams share', () => {
    const scoped = parseConfig({ ...config, team: { field: 'Team', value: 'api' } }) as Config
    saveSnapshot(own, { ...snapshot([issue(1, { team: 'api', epic: 'app#100', status: 'In Progress' })]), fetchedAt: NOW.toISOString() })
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [own.dir]: record({ value: 'api', lead: 'Lead', unit: 'app' }), [web.dir]: record({}) } }))
    writeFileSync(join(shared, 'board-k.json'), JSON.stringify({ version: 1, key: 'k', fetchedAt: NOW.toISOString(), board: { items: [issue(100, { team: 'web' }), issue(1, { team: 'api', epic: 'app#100', status: 'In Progress' })], openIssues: [] } }))
    const sent: AgentMessageSend[] = []
    tell(sent, undefined, scoped)
    assert.deepEqual(sent.map((one) => `${one.toTeam} ${one.to}`), ['web-unit WebLead'])
    assert.match(sent[0]?.text ?? '', /M-TICKET-DEAD app-1/)
    const inWeb = parseConfig({ ...config, team: { field: 'Team', value: 'web' } }) as Config
    assert.deepEqual(lintAll(loadContext(own, inWeb, NOW, fakePorts({}).sessions)).active.filter((one) => one.team !== undefined), [])
  })

  it('each lead of the tickets that are for its own team, where the tickets are for two teams', () => {
    const api = paths(join(root, 'api'))
    mkdirSync(dirname(api.memberStates), { recursive: true })
    writeFileSync(api.memberStates, `${JSON.stringify({ at: ago(10), sessionId: 's-ApiLead', name: 'ApiLead', state: 'busy' })}\n`)
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [own.dir]: record({ field: null, value: null, lead: 'Lead', unit: 'app' }), [api.dir]: record({ value: 'api', lead: 'ApiLead', unit: 'api-unit' }), [web.dir]: record({}) } }))
    saveSnapshot(own, { ...snapshot([...items.slice(0, 2), issue(2, { team: 'api', status: 'In Progress' })]), fetchedAt: NOW.toISOString() })
    const sent: AgentMessageSend[] = []
    tell(sent)
    assert.deepEqual(sent.map((one) => [one.to, /app-1/.test(one.text), /app-2/.test(one.text)]), [['ApiLead', false, true], ['WebLead', true, false]])
  })

  it('and not the lead of another team that runs on this machine', () => {
    const api = paths(join(root, 'api'))
    mkdirSync(dirname(api.memberStates), { recursive: true })
    writeFileSync(api.memberStates, `${JSON.stringify({ at: ago(10), sessionId: 's-ApiLead', name: 'ApiLead', state: 'busy' })}\n`)
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [own.dir]: record({ field: null, value: null, lead: 'Lead', unit: 'app' }), [api.dir]: record({ value: 'api', lead: 'ApiLead', unit: 'api-unit' }), [web.dir]: record({}) } }))
    const sent: AgentMessageSend[] = []
    tell(sent)
    assert.deepEqual(sent.map((one) => `${one.toTeam} ${one.to}`), ['web-unit WebLead'])
  })

  it('not again at the next refresh, and again when what the finding says changes or it is gone and comes back', () => {
    const sent: AgentMessageSend[] = []
    tell(sent)
    tell(sent, undefined, config, new Date(NOW.getTime() + 60_000))
    assert.equal(sent.length, 1)
    writeJson(own.ticketSessions, [session(1, { deadReason: 'refused again' }), session(2)])
    tell(sent)
    assert.equal(sent.length, 2)
    writeJson(own.ticketSessions, [session(2)])
    tell(sent)
    writeJson(own.ticketSessions, [session(1, { deadReason: 'refused again' }), session(2)])
    tell(sent)
    assert.equal(sent.length, 3)
  })

  it('again at the next refresh where the node did not take the message, and the line says why', () => {
    const sent: AgentMessageSend[] = []
    const said = tell(sent, () => ({ kind: 'unreachable', reason: 'no node' }))
    assert.match(said ?? '', /could not be told/)
    tell(sent)
    assert.equal(sent.length, 2)
  })

  it('takes a record of fingerprints alone as what was told, in the lint and in the telling: nothing is told twice', () => {
    const sent: AgentMessageSend[] = []
    tell(sent)
    const { told } = JSON.parse(readFileSync(own.ticketTold, 'utf8')) as { told: Record<string, string> }
    for (const record of [told, {}]) {
      writeJson(own.ticketTold, record)
      assert.equal(lintAll(loadContext(own, config, NOW, fakePorts().sessions)).active.some((one) => one.rule === 'M-TICKET-LEAD-NOT-TOLD'), false)
    }
    writeJson(own.ticketTold, told)
    tell(sent)
    assert.equal(sent.length, 1)
    assert.deepEqual(JSON.parse(readFileSync(own.ticketTold, 'utf8')), { told, problems: {} })
  })

  it('takes a reason that is no text as none', () => {
    writeJson(own.ticketTold, { told: {}, problems: { web: 5 } })
    assert.equal(lintAll(loadContext(own, config, NOW, fakePorts().sessions)).active.some((one) => one.rule === 'M-TICKET-LEAD-NOT-TOLD'), false)
  })

  it('takes a record that is not of its form as nothing told', () => {
    for (const record of [null, [], 'x', { told: 5, problems: null }, { told: { a: 1 } }]) {
      writeJson(own.ticketTold, record)
      const sent: AgentMessageSend[] = []
      tell(sent)
      assert.equal(sent.length, 1, JSON.stringify(record))
    }
  })

  it('says why it could not, once for each reason: the line is not said again while the reason is the same, and is said again when it changes', () => {
    const sent: AgentMessageSend[] = []
    const refuse = (reason: string) => (): AgentMessageOutcome => ({ kind: 'unreachable', reason })
    assert.match(tell(sent, refuse('no node')) ?? '', /no node/)
    assert.equal(tell(sent, refuse('no node')), null)
    assert.equal(tell(sent, refuse('no node')), null)
    assert.match(tell(sent, refuse('node asleep')) ?? '', /node asleep/)
    assert.equal(sent.length, 4)
  })

  it('is said again for a reason that came back after the message was taken in between', () => {
    const sent: AgentMessageSend[] = []
    const refuse = (): AgentMessageOutcome => ({ kind: 'unreachable', reason: 'no node' })
    assert.match(tell(sent, refuse) ?? '', /no node/)
    assert.equal(tell(sent), null)
    writeJson(own.ticketSessions, [session(1, { deadReason: 'refused again' }), session(2)])
    assert.match(tell(sent, refuse) ?? '', /no node/)
  })

  it('stands as a finding of the team while the lead cannot be told, with the reason, and is gone when the message is taken', () => {
    const rules = (): string[] => lintAll(loadContext(own, config, NOW, fakePorts().sessions)).active.filter((one) => one.rule === 'M-TICKET-LEAD-NOT-TOLD').map((one) => `${one.subject}: ${one.message}`)
    assert.deepEqual(rules(), [])
    tell([], () => ({ kind: 'unreachable', reason: 'no node' }))
    assert.equal(rules().length, 1)
    assert.match(rules()[0] ?? '', /^web: .*team web.*no node/)
    tell([], () => ({ kind: 'unreachable', reason: 'no node' }))
    assert.equal(rules().length, 1)
    tell([])
    assert.deepEqual(rules(), [])
  })

  it('is no finding once the team is no longer set to tell', () => {
    tell([], () => ({ kind: 'unreachable', reason: 'no node' }))
    const off = { ...config, otherTeams: { enabled: false, tell: false } } as Config
    assert.equal(lintAll(loadContext(own, off, NOW, fakePorts().sessions)).active.some((one) => one.rule === 'M-TICKET-LEAD-NOT-TOLD'), false)
  })

  it('is no finding where the lead is not running, so that nothing was tried', () => {
    const rules = (): number => lintAll(loadContext(own, config, NOW, fakePorts().sessions)).active.filter((one) => one.rule === 'M-TICKET-LEAD-NOT-TOLD').length
    tell([], () => ({ kind: 'unreachable', reason: 'no node' }))
    assert.equal(rules(), 1)
    seen('WebLead', 25 * 60)
    tell([], () => ({ kind: 'unreachable', reason: 'no node' }))
    assert.equal(rules(), 0)
  })

  it('not where no session of the lead was seen in the last day, or the record names no lead or unit, or the team is not on this board, or the records cannot be read', () => {
    seen('WebLead', 25 * 60)
    for (const [over, why] of [[{}, 'lead not seen'], [{ lead: undefined }, 'no lead'], [{ unit: undefined }, 'no unit'], [{ key: 'other' }, 'another board'], [{ at: ago(25 * 60) }, 'stale']] as const) {
      if (why === 'lead not seen') writeScopes(over)
      else {
        seen('WebLead', 30)
        writeScopes(over)
      }
      const sent: AgentMessageSend[] = []
      tell(sent)
      assert.equal(sent.length, 0, why)
    }
    seen('WebLead', 30)
    const sent: AgentMessageSend[] = []
    writeFileSync(join(shared, 'scopes.json'), JSON.stringify({ version: 1, records: { [own.dir]: record({ key: null, field: null, value: null }), [web.dir]: record({ key: null }) } }))
    tell(sent)
    assert.equal(sent.length, 0, 'boards that are not shared')
    writeFileSync(join(shared, 'scopes.json'), '{')
    tell(sent)
    assert.equal(sent.length, 0, 'unreadable')
  })

  it('not where this machine has no key of the Worker, and the line says so', () => {
    const sent: AgentMessageSend[] = []
    const ports = fakePorts({ agentMessages: { send: (message) => (sent.push(message), { kind: 'taken', id: 'm', state: 'delivered' }) } })
    assert.match(tellTicketLeads(own, config, ports, NOW, 'another-machine', shared) ?? '', /The lead of web could not be told/)
    assert.equal(sent.length, 0)
  })

  it('not unless the team is set to tell', () => {
    const sent: AgentMessageSend[] = []
    tell(sent, undefined, { ...config, otherTeams: { enabled: false, tell: false } })
    assert.equal(sent.length, 0)
  })
})
