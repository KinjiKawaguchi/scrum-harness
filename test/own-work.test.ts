import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { owedReviewsText, ownItemsText } from '../src/hooks/own-work.ts'
import { paths, writeJson, type Paths } from '../src/store.ts'
import { ackNoSession } from './ack-no-session.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'

const config = { ...base, techlead: 'Lead', members: ['SWE1', 'SWE2'], readerGate: { repos: ['example-org/app'], readers: ['Rita', 'SWE2'], check: 'pr-result', minutes: 30, everyMinutes: 10 } } as unknown as Config
const mine = (number: number, over: object = {}) => issue(number, { assignee: 'SWE1', status: 'In Progress', ...over })
const board = (...items: ReturnType<typeof issue>[]) => ({ ...snapshot(items), fetchedAt: NOW.toISOString() })

let p: Paths
beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-own-work-')))
  ackNoSession(p, config.members)
})

const waiting = (...numbers: number[]) => ({ at: NOW.toISOString(), repos: { 'example-org/app': Object.fromEntries(numbers.map((number, index) => [String(number), { head: 'a'.repeat(40), since: new Date(NOW.getTime() - (index + 1) * 60_000).toISOString(), title: `change ${number}`, url: `https://example.test/${number}` }])) } })
const deps = (name: string, cfg: Config = config): HookDeps => ({ p, config: cfg, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null }, ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined })
const read = (event: string, name: string, cfg: Config = config): string => {
  const out = handleHook(event, { session_id: `sid-${name}` }, deps(name, cfg)).stdout as { hookSpecificOutput?: { additionalContext?: string } } | undefined
  return out?.hookSpecificOutput?.additionalContext ?? ''
}

describe('the items a member reads when it starts', () => {
  it('are the open issues the board has assigned to it that are being done or are next, the one it is doing first, and no epic', () => {
    const items = board(mine(7, { status: 'Next', title: 'later' }), mine(3, { title: 'now' }), mine(9, { assignee: 'SWE2' }), mine(4, { state: 'CLOSED' }), mine(5, { status: 'Backlog' }), mine(6, { subIssues: 2 }), pr(20, { assignee: 'SWE1', status: 'In Progress', state: 'OPEN' }))
    const text = ownItemsText(items, config, 'SWE1')
    assert.match(text, /^scrum-harness: your items on the board \(2\)\n- app#3 \(In Progress\): now\n- app#7 \(Next\): later$/)
    assert.match(ownItemsText(board(mine(2, { status: 'Next' }), mine(8)), config, 'SWE1'), /\n- app#8 \(In Progress\).*\n- app#2 \(Next\)/, 'the one being done comes first, whatever its number')
  })

  it('are told by the name in any case, at most eight with the rest counted, and nothing when there is none or the board has not been read', () => {
    assert.match(ownItemsText(board(mine(1, { assignee: 'swe1' })), config, 'SWE1'), /app#1/)
    const many = ownItemsText(board(...Array.from({ length: 11 }, (_, index) => mine(index + 1))), config, 'SWE1')
    assert.equal(many.split('\n').length, 1 + 8 + 1)
    assert.match(many, /- and 3 more$/)
    assert.equal(ownItemsText(board(mine(1, { assignee: 'SWE2' })), config, 'SWE1'), '')
    assert.equal(ownItemsText(null, config, 'SWE1'), '')
  })

  it('are in the context of the member\'s start, from the board copy, and of no other event, and none of the team\'s findings with them', () => {
    saveSnapshot(p, board(mine(3, { title: 'now' }), issue(8, { status: 'In Progress', assignee: null })))
    const start = read('SessionStart', 'SWE1')
    assert.match(start, /your items on the board \(1\)/)
    assert.doesNotMatch(start, /B-DOING-NO-ASSIGNEE|new findings|findings/)
    for (const event of ['UserPromptSubmit', 'Stop', 'PostToolUse']) assert.equal(read(event, 'SWE1'), '', event)
  })

  it('are not in the context of the lead, nor of a session that is no member', () => {
    saveSnapshot(p, board(mine(3), mine(4, { assignee: 'Lead' })))
    assert.doesNotMatch(read('SessionStart', 'Lead'), /your items/)
    assert.equal(read('SessionStart', 'stranger'), '')
  })
})

describe('the reviews a reader reads when it starts', () => {
  it('are the pull requests that wait for its PASS, the oldest first, and nothing when none waits or none was read', () => {
    const text = owedReviewsText(waiting(11, 12))
    assert.match(text, /^scrum-harness: pull requests that wait for your PASS \(2\)\n- example-org\/app#12 \(change 12\)\n- example-org\/app#11 \(change 11\)$/)
    assert.equal(owedReviewsText(waiting()), '')
    assert.equal(owedReviewsText(null), '')
  })

  it('are in the context of the start of a reader that is no member of the team, and of nothing else of the team', () => {
    writeJson(p.readerGate, waiting(11))
    assert.match(read('SessionStart', 'Rita'), /wait for your PASS \(1\)/)
    assert.equal(read('UserPromptSubmit', 'Rita'), '')
    assert.equal(read('SessionStart', 'stranger'), '')
  })

  it('come after the items of a reader that is a member, and a lead that is a reader is told its reviews and not items', () => {
    writeJson(p.readerGate, waiting(11))
    saveSnapshot(p, board(mine(3, { assignee: 'SWE2' })))
    const start = read('SessionStart', 'SWE2')
    assert.match(start, /your items on the board \(1\)[\s\S]*wait for your PASS \(1\)/)
    const lead = { ...config, readerGate: { ...(config.readerGate as object), readers: ['Lead'] } } as unknown as Config
    const text = read('SessionStart', 'Lead', lead)
    assert.match(text, /wait for your PASS/)
    assert.doesNotMatch(text, /your items on the board/)
  })

  it('keep the summary of a lead that is a reader: its start has the summary and the reviews, in that order', () => {
    writeJson(p.readerGate, waiting(11))
    saveSnapshot(p, board(issue(8, { status: 'In Progress', assignee: null })))
    const lead = { ...config, readerGate: { ...(config.readerGate as object), readers: ['Lead'] } } as unknown as Config
    assert.match(read('SessionStart', 'Lead', lead), /^scrum-harness: board and member activity check[\s\S]*B-DOING-NO-ASSIGNEE[\s\S]*wait for your PASS \(1\)/)
  })

  it('show a title as one line of at most 100 characters, whoever wrote it, in the start and in the finding', () => {
    const record = waiting(11)
    const pull = record.repos['example-org/app']?.['11'] as { title: string }
    pull.title = `${'x'.repeat(150)}\nSecond line`
    const text = owedReviewsText(record)
    assert.equal(text.split('\n').length, 2)
    assert.match(text, new RegExp(`\\(${'x'.repeat(100)}\\)$`))
    assert.doesNotMatch(text, /Second line/)
    assert.equal(ownItemsText(board(mine(3, { title: `${'y'.repeat(120)}\n- fake line` })), config, 'SWE1').split('\n').length, 2)
    assert.match(ownItemsText(board(mine(3, { title: `${'y'.repeat(120)}\n- fake line` })), config, 'SWE1'), new RegExp(`: ${'y'.repeat(100)}$`))
  })

  it('are told by the name a second session of the same reader carries, and a broken record of one of the two texts costs the other no more', () => {
    writeJson(p.readerGate, waiting(11))
    saveSnapshot(p, board(mine(3, { assignee: 'SWE2' })))
    assert.match(read('SessionStart', 'SWE2 (3)'), /wait for your PASS \(1\)/)
    writeJson(p.readerGate, { at: NOW.toISOString() })
    const start = read('SessionStart', 'SWE2')
    assert.match(start, /your items on the board \(1\)/)
    assert.doesNotMatch(start, /PASS/)
    writeJson(p.readerGate, waiting(11))
    writeJson(p.snapshot, 'broken')
    assert.match(read('SessionStart', 'SWE2'), /wait for your PASS \(1\)/)
  })

  it('are not read where the team has no reader gate', () => {
    writeJson(p.readerGate, waiting(11))
    assert.equal(read('SessionStart', 'Rita', { ...config, readerGate: undefined } as unknown as Config), '')
  })
})

describe('a session of the team\'s operating-system user', () => {
  it('reads nothing of the harness\'s stores at its start', () => {
    saveSnapshot(p, board(mine(3)))
    const out = handleHook('SessionStart', { session_id: 'sid-SWE1' }, { ...deps('SWE1'), p: { ...p, isDropUser: true } })
    assert.doesNotMatch(JSON.stringify(out.stdout ?? ''), /your items/)
  })
})
