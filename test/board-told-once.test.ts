import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { BOARD_TOLD_KEPT_MS, boardToldPath } from '../src/otherteams/board-told.ts'
import { tellLeadOfFindings } from '../src/otherteams/tell.ts'
import type { AgentMessageOutcome, AgentMessageSend, BoardSource } from '../src/ports/index.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'
import { world as talkWorld } from './talk-fixture.ts'

const ABOVE = { team: 'core', name: 'CoreLead' }
const config: Config = parseConfig({
  ...base,
  techlead: 'Lead',
  members: ['Alice'],
  orgUnit: 'app',
  upperLead: ABOVE,
  otherTeams: { tell: true },
  runtime: { talk: { enabled: true, rootKey: talkWorld().root.publicKey, owner: 'alice', org: 'acme', team: 'app' } },
  launch: { tmuxSession: 'team', members: { Lead: { dir: '/x' }, Alice: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, machines: { box: { hostname: 'box-1', keys: { agency: '/opt/agency/bin/agency', dir: '/keys' } } } } },
}) as Config

const idle = (name: string): SessionSignal => ({ sessionId: `sess-${name}`, name, state: 'idle', since: new Date(NOW.getTime() - 600 * 60_000).toISOString(), updatedAt: NOW.toISOString(), isAlive: true, nameSince: null })
let previous: string | undefined

beforeEach(() => {
  previous = process.env.SCRUM_SHARED_DIR
  process.env.SCRUM_SHARED_DIR = mkdtempSync(join(tmpdir(), 'scrum-told-shared-'))
})
afterEach(() => {
  if (previous === undefined) delete process.env.SCRUM_SHARED_DIR
  else process.env.SCRUM_SHARED_DIR = previous
})

/** Teams that read one board copy (the key), each with its own folder, the same board and its own idle member; they tell into `sent`. */
function teams(names: readonly string[], key: string, sent: AgentMessageSend[], answer: () => AgentMessageOutcome = () => ({ kind: 'taken', id: 'm', state: 'delivered' })) {
  const root = mkdtempSync(join(tmpdir(), 'scrum-board-told-'))
  const board = { ...fakePorts().board, shared: { key } } as unknown as BoardSource
  return names.map((name) => {
    const dir = join(root, name)
    mkdirSync(dir, { recursive: true })
    const p = paths(dir)
    saveSnapshot(p, { ...snapshot([issue(42, { status: 'In Progress', assignee: null })]), fetchedAt: NOW.toISOString() })
    const ports = fakePorts({ board, agentMessages: { send: (message) => (sent.push(message), answer()) }, sessions: { find: () => ({ name: null, pid: null }), signals: () => [idle('Alice')] } })
    return { name, tell: (now: Date = NOW) => tellLeadOfFindings(p, config, ports, now, 'box-1') }
  })
}

describe('an overrun is told to the lead once for the teams that read the same board copy', () => {
  const sprintConfig: Config = { ...config, sprint: { checkpoints: ['08:00', '13:00', '21:00'], utcOffset: '+09:00', pointsField: 'Points', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3, '8': 5 } } }
  const doingSince = [{ at: new Date(NOW.getTime() - 5 * 86_400_000).toISOString(), status: 'In Progress' }]

  function sprintTeams(names: readonly string[], key: string, sent: AgentMessageSend[]) {
    const root = mkdtempSync(join(tmpdir(), 'scrum-board-told-sprint-'))
    const board = { ...fakePorts().board, shared: { key } } as unknown as BoardSource
    return names.map((name) => {
      const dir = join(root, name)
      mkdirSync(dir, { recursive: true })
      const p = paths(dir)
      saveSnapshot(p, { ...snapshot([issue(42, { status: 'In Progress', assignee: 'Alice', points: 3, statusEvents: doingSince })]), fetchedAt: NOW.toISOString() })
      const ports = fakePorts({ board, agentMessages: { send: (message) => (sent.push(message), { kind: 'taken', id: 'm', state: 'delivered' } as AgentMessageOutcome) }, sessions: { find: () => ({ name: null, pid: null }), signals: () => [{ ...idle('Alice'), state: 'busy' as const }] } })
      return { tell: () => tellLeadOfFindings(p, sprintConfig, ports, NOW, 'box-1') }
    })
  }

  it('reaches the lead, from the first team to see it only', () => {
    const sent: AgentMessageSend[] = []
    const [first, second, third] = sprintTeams(['epic-1', 'epic-2', 'epic-3'], 'board-key-sprint', sent)
    first?.tell()
    second?.tell()
    third?.tell()
    assert.equal(sent.filter((one) => one.text.includes('S-POINTS-OVER')).length, 1)
  })

  it('is told by each team when the teams do not share a board copy', () => {
    const sent: AgentMessageSend[] = []
    const [first] = sprintTeams(['epic-1'], 'board-key-one', sent)
    const [second] = sprintTeams(['epic-2'], 'board-key-two', sent)
    first?.tell()
    second?.tell()
    assert.equal(sent.filter((one) => one.text.includes('S-POINTS-OVER')).length, 2)
  })
})

describe('a finding of the board is told to the lead once for the teams that read the same board copy', () => {
  it('is told by the first team only, and the other teams send what is their own', () => {
    const sent: AgentMessageSend[] = []
    const [first, second, third] = teams(['epic-1', 'epic-2', 'epic-3'], 'board-key-a', sent)
    first?.tell()
    second?.tell()
    third?.tell()
    const lines = sent.map((one) => one.text.split('\n').filter((line) => line.startsWith('- [')).map((line) => line.replace(/^- \[[^\]]*\] /, '').split(':')[0]))
    assert.deepEqual(lines.map((rules) => rules?.some((rule) => rule?.startsWith('B-DOING-NO-ASSIGNEE'))), [true, false, false])
    assert.deepEqual(lines.map((rules) => rules?.filter((rule) => rule?.startsWith('T-IDLE')).length), [1, 1, 1], 'the finding of each team itself is told by that team')
  })

  it('tells nothing twice, and is told again by a team that sees it once no team has for a while', () => {
    const sent: AgentMessageSend[] = []
    const [first, second] = teams(['epic-1', 'epic-2'], 'board-key-b', sent)
    const isBoardTold = (one: AgentMessageSend): boolean => one.text.includes('B-DOING-NO-ASSIGNEE')
    first?.tell()
    first?.tell(new Date(NOW.getTime() + 60_000))
    second?.tell(new Date(NOW.getTime() + 2 * 60_000))
    assert.equal(sent.filter(isBoardTold).length, 1, 'the team that saw it again keeps it standing, and the other does not tell it')
    second?.tell(new Date(NOW.getTime() + 2 * 60_000 + 3 * BOARD_TOLD_KEPT_MS))
    assert.equal(sent.filter(isBoardTold).length, 1, 'a team that has told it as covered does not tell it later')
    const [third] = teams(['epic-3'], 'board-key-b', sent)
    third?.tell(new Date(NOW.getTime() + 3 * BOARD_TOLD_KEPT_MS))
    assert.equal(sent.filter(isBoardTold).length, 2, 'a team that comes to it after no team saw it for a while tells it')
  })

  it('is not taken as told by the others when the first team could not send it', () => {
    const sent: AgentMessageSend[] = []
    const [first] = teams(['epic-1'], 'board-key-e', sent, () => ({ kind: 'refused', reason: 'not served' }))
    first?.tell()
    const [second] = teams(['epic-2'], 'board-key-e', sent)
    second?.tell()
    assert.equal(sent.filter((one) => one.text.includes('B-DOING-NO-ASSIGNEE')).length, 2, 'the second team tells it: the first did not get it through')
    assert.equal(sent.filter((one, index) => index === 1 && one.text.includes('B-DOING-NO-ASSIGNEE')).length, 1)
  })

  it('tells nothing while another team\'s refresh holds the record, and tells it at the next refresh', () => {
    const sent: AgentMessageSend[] = []
    const [first] = teams(['epic-1'], 'board-key-f', sent)
    const path = boardToldPath({ shared: { key: 'board-key-f' } } as unknown as BoardSource) as string
    writeFileSync(`${path}.lock`, String(process.ppid))
    assert.equal(first?.tell(), null)
    assert.equal(sent.length, 0)
    rmSync(`${path}.lock`)
    first?.tell()
    assert.equal(sent.length, 1)
  })

  it('is told by each team when the teams do not read the same board copy', () => {
    const sent: AgentMessageSend[] = []
    const [first] = teams(['epic-1'], 'board-key-c', sent)
    const [second] = teams(['epic-2'], 'board-key-d', sent)
    first?.tell()
    second?.tell()
    assert.equal(sent.filter((one) => one.text.includes('B-DOING-NO-ASSIGNEE')).length, 2)
  })
})
