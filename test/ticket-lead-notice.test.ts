import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agencyAgentMessages, sendWordsOf } from '../src/adapters/agency/agent-messages.ts'
import type { Run } from '../src/adapters/run.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { AgentMessageOutcome, AgentMessageSend, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { localKeyPlanOf } from '../src/tickets/lead-notice.ts'
import { endTicketSessions } from '../src/tickets/refresh.ts'
import { readTicketSessions, saveTicketSessions, type TicketSession } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-lead-'))
const worktrees = join(dir, 'tickets')
const LEAD = { team: 'core', name: 'CoreLead' }
const KEYS = { agency: '/opt/agency/bin/agency', dir: '/keys' }
const ticketOf = (liveness: object) => ({ worktrees, repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: KEYS } }, liveness })
const configOf = (liveness: object = { lead: LEAD }) =>
  parseConfig({
    ...base,
    techlead: 'Lead',
    members: ['Alice'],
    orgUnit: 'app',
    runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
    launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, ticket: ticketOf(liveness) },
  }) as Config

const open: TicketRead = { title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }
const UNKNOWN = ['Allow this tool to run?', '\u276f 1. Yes', '  2. No', 'enter to confirm \u00b7 esc to cancel'].join('\n')
const record: TicketSession = { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: join(worktrees, 'app-42'), startedAt: '2026-10-07T00:00:00.000Z' }

function world(cfg: Config, answers: readonly AgentMessageOutcome[], machine = 'box-1') {
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-lead-state-')))
  saveTicketSessions(p.ticketSessions, [record])
  mkdirSync(record.worktree, { recursive: true })
  let time = NOW.getTime()
  let screen = UNKNOWN
  const sent: AgentMessageSend[] = []
  const deps: TicketDeps = { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: () => undefined, signals: () => [], machine }
  const ports = fakePorts({
    members: { windows: () => ['app-42'], holdsMember: () => true, start: () => undefined, stop: () => undefined, screen: () => screen, say: () => undefined, press: () => undefined },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => open, pullRequestOf: () => 'none' },
    agentMessages: { send: (message) => (sent.push(message), answers[sent.length - 1] ?? { kind: 'unreachable', reason: 'no answer left' }) },
  })
  return {
    p,
    sent,
    run: () => endTicketSessions(cfg, ports, deps).join('\n'),
    advance: (minutes: number) => void (time += minutes * 60_000),
    show: (text: string) => void (screen = text),
  }
}

const TAKEN: AgentMessageOutcome = { kind: 'taken', id: 'm-1', state: 'delivered' }

describe('the lead of a session that waits at a question', () => {
  it('is told once, at promptMinutes, by an agent message written as the Worker with its key on this machine', () => {
    const w = world(configOf(), [TAKEN])
    w.run()
    w.advance(9)
    w.run()
    assert.equal(w.sent.length, 0)
    w.advance(2)
    assert.match(w.run(), /nothing answers it\napp-42: app#42: CoreLead of core is told of the question by agent message/)
    const [message] = w.sent
    assert.deepEqual([message?.toTeam, message?.to, message?.key], ['core', 'CoreLead', { agency: KEYS.agency, file: '/keys/acme@app@AppWorker.key', org: 'acme', team: 'app', worker: 'AppWorker' }])
    assert.match(message?.text ?? '', /^The ticket session app-42 of team app \(app#42, on box-1\) has shown a question for 11 minutes, and nothing answers it\. Could you answer it in its tmux window \(team:app-42\), or set an answer .* in launch\.ticket\.liveness\.answers\?/)
    assert.equal(readTicketSessions(w.p.ticketSessions)[0]?.waiting?.isLeadTold, true)
    w.advance(30)
    assert.equal(w.run(), '')
    assert.equal(w.sent.length, 1)
  })

  it('is tried again at each refresh until the node takes it, with each new reason told once', () => {
    const w = world(configOf(), [{ kind: 'unreachable', reason: 'connection refused' }, { kind: 'unreachable', reason: 'connection refused' }, { kind: 'refused', reason: 'no such agent' }, TAKEN])
    w.run()
    w.advance(11)
    assert.match(w.run(), /could not be told .*tried again at the next refresh.*could not be reached: connection refused/)
    assert.equal(w.run(), '')
    assert.match(w.run(), /the node refused it: no such agent/)
    assert.match(w.run(), /is told of the question/)
    const waiting = readTicketSessions(w.p.ticketSessions)[0]?.waiting
    assert.deepEqual([waiting?.isLeadTold, waiting?.leadProblem, w.sent.length], [true, undefined, 4])
  })

  it('is told again for the next question of the session', () => {
    const w = world(configOf(), [TAKEN, TAKEN])
    w.run()
    w.advance(11)
    w.run()
    w.show('working\nesc to interrupt')
    w.run()
    w.show(UNKNOWN.replace('this tool', 'another tool'))
    w.run()
    w.advance(11)
    w.run()
    assert.equal(w.sent.length, 2)
  })

  it('is not told when no lead is set, and the key missing on this machine is said once', () => {
    const none = world(configOf({}), [TAKEN])
    none.run()
    none.advance(11)
    none.run()
    assert.equal(none.sent.length, 0)
    const elsewhere = world(configOf(), [TAKEN], 'other')
    elsewhere.run()
    elsewhere.advance(11)
    assert.match(elsewhere.run(), /could not be told .*launch\.ticket\.machines\.other\.keys is not set/)
    assert.equal(elsewhere.run(), '')
    assert.equal(elsewhere.sent.length, 0)
  })

  it('finds the key of this machine by its hostname or its listed name', () => {
    const cfg = configOf()
    assert.deepEqual(['box-1', 'BOX-1', 'box', 'other'].map((one) => 'file' in localKeyPlanOf(cfg, one)), [true, true, true, false])
  })
})

describe('launch.ticket.liveness.lead in the configuration', () => {
  const raw = { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker' }
  it('takes a team and a name, and refuses any other shape', () => {
    assert.deepEqual(parseTicket({ ...raw, liveness: { lead: LEAD } })?.liveness?.lead, LEAD)
    for (const lead of [{ team: 'core' }, { team: 'core', name: 'Lead', more: 1 }, { team: 'a/b', name: 'Lead' }, { team: 'core', name: '-x' }, { team: 'core', name: 7 }, 'CoreLead']) {
      assert.equal(parseTicket({ ...raw, liveness: { lead } }), null)
    }
  })
})

describe('the agent messages of agency', () => {
  const message: AgentMessageSend = { key: { agency: '/opt/agency', file: '/keys/k.key', org: 'acme', team: 'app', worker: 'AppWorker' }, toTeam: 'core', to: 'CoreLead', text: 'Could you look; it waits.' }
  const runWith = (status: number | null, stdout: string, stderr = ''): { run: Run; calls: (readonly [string, readonly string[]])[] } => {
    const calls: (readonly [string, readonly string[]])[] = []
    return { calls, run: (command, args) => (calls.push([command, args]), { status, stdout, stderr }) }
  }

  it('runs one send-message with the key by its file and the text as one argument', () => {
    const fake = runWith(0, '{"id":"m-9","state":"queued"}\n')
    assert.deepEqual(agencyAgentMessages(fake.run).send(message), { kind: 'taken', id: 'm-9', state: 'queued' })
    assert.deepEqual(fake.calls, [['/opt/agency', sendWordsOf(message)]])
    assert.deepEqual(sendWordsOf(message), ['agent-key', 'send-message', '--org', 'acme', '--team', 'app', '--as', 'AppWorker', '--key', '/keys/k.key', '--to-team', 'core', '--to', 'CoreLead', '--text', 'Could you look; it waits.'])
  })

  it('names the data directory of the node when the machine has one, and does not when it has none', () => {
    const there: AgentMessageSend = { ...message, key: { ...message.key, nodeDir: '/srv/node/data' } }
    assert.deepEqual(sendWordsOf(there).slice(0, 4), ['agent-key', 'send-message', '--dir', '/srv/node/data'])
    const fake = runWith(0, '{"id":"m-9","state":"queued"}\n')
    agencyAgentMessages(fake.run).send(there)
    assert.equal(fake.calls[0]?.[1].includes('--dir'), true, 'the call that is made carries it')
    assert.equal(sendWordsOf(message).includes('--dir'), false)
  })

  it('tells a refusal (exit 1) from a node that cannot be reached (exit 2, a timeout), and takes an odd success as taken', () => {
    assert.deepEqual(agencyAgentMessages(runWith(1, '', 'refused: no such agent\n').run).send(message), { kind: 'refused', reason: 'refused: no such agent' })
    assert.deepEqual(agencyAgentMessages(runWith(2, '', 'unreachable').run).send(message), { kind: 'unreachable', reason: 'unreachable' })
    assert.deepEqual(agencyAgentMessages(runWith(null, '', '').run).send(message), { kind: 'unreachable', reason: 'exit ?' })
    assert.deepEqual(agencyAgentMessages(runWith(0, 'sent').run).send(message), { kind: 'taken', id: '?', state: '?' })
  })
})
