import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubBoardWriter } from '../src/adapters/github/board-writer.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { parseRuntimeRequest } from '../src/agency-runtime/request.ts'
import { itemNamed } from '../src/agency-runtime/tickets.ts'
import type { Tickets } from '../src/agency-runtime/types.ts'
import { loadSnapshot, saveSnapshot } from '../src/board/snapshot.ts'
import type { BoardItem } from '../src/board/types.ts'
import type { Config } from '../src/config.ts'
import type { BoardSource } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const config: Config = { ...base, team: { field: 'Team', value: 'Harness', adoptsUnassigned: false } }
const own = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { team: 'Harness', ...overrides })
const other = (number: number, overrides: Partial<BoardItem> = {}): BoardItem => issue(number, { team: 'Web', ...overrides })
const request = (extra: object = {}) => ({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'moveTicket', target: 'app#2', status: 'inProgress', from: 'Alice', ...extra })

describe('the moveTicket request', () => {
  const parse = (extra: object) => parseRuntimeRequest(JSON.stringify(request(extra)))
  it('takes a target, one of the five statuses and the participant it is for', () => {
    assert.deepEqual(parse({}), { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'moveTicket', target: 'app#2', status: 'inProgress', from: 'Alice' })
    for (const status of ['backlog', 'next', 'inProgress', 'release', 'done']) assert.equal((parse({ status }) as { status: string }).status, status)
  })

  it('refuses what does not fit as a 400, and a status that is not one of the five', () => {
    for (const extra of [{ target: '' }, { target: 'a b' }, { target: 'x'.repeat(121) }, { target: 'caf\u00e9' }, { status: 'doing' }, { status: 'Done' }, { status: 3 }, { status: undefined }, { from: '' }, { from: 7 }, { from: 'x'.repeat(81) }]) {
      assert.equal((parse(extra) as { status?: number }).status, 400, JSON.stringify(extra))
    }
  })
})

describe('the GitHub board writer', () => {
  const writer = (scripts: object) => githubBoardWriter({ ...config, scripts }, () => '', () => '')
  it('can set Status when scripts.setStatus is configured, with or without a script for the assignee, and cannot without it', () => {
    assert.deepEqual([writer({ setStatus: 'set-status.sh' }).canSetStatus, writer({ setStatus: 'set-status.sh', setAssignee: 'assign.sh' }).canSetStatus, writer({ setAssignee: 'assign.sh' }).canSetStatus, writer({}).canSetStatus], [true, true, false, false])
    assert.equal(writer({ setStatus: 'set-status.sh' }).canAssign, false)
  })
})

describe('the item a reference names', () => {
  it('is the one item that has it, and none when two items of different owners\' repositories have it or none does', () => {
    const items = [other(7, { repo: 'bob/app' }), own(7), own(8)]
    assert.equal(itemNamed(items, 'app#8')?.number, 8)
    assert.equal(itemNamed(items, 'app#7'), undefined)
    assert.equal(itemNamed([...items].reverse(), 'app#7'), undefined)
    assert.equal(itemNamed(items, 'app#99'), undefined)
  })
})

describe('the moveTicket op', () => {
  let shared: string
  let p: ReturnType<typeof paths>
  const written: [number | null, string][] = []
  const source: BoardSource = { fetchSnapshot: () => { throw new Error('not read') }, statusEvents: () => new Map(), shared: { key: 'k1', readWhole: () => { throw new Error('not read') }, scope: () => { throw new Error('not read') } } }
  const deps = (options: { canSetStatus?: boolean; fail?: boolean } = {}): RuntimeDeps => {
    const ports = fakePorts({ board: source })
    const setStatus = (item: BoardItem, status: string) => {
      if (options.fail === true) throw new Error('the board refused')
      written.push([item.number, status])
    }
    return { p, config, now: NOW, ports: { ...ports, writer: { ...ports.writer, setStatus, canSetStatus: options.canSetStatus !== false } }, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined }
  }
  const run = (extra: object = {}, options: { canSetStatus?: boolean; fail?: boolean } = {}) => {
    const output = runRuntime(JSON.stringify(request(extra)), deps(options))
    return { exitCode: output.exitCode, body: JSON.parse(output.stdout) as { result?: object; error?: { status: number; message: string } } }
  }
  const call = (op: object, options: { canSetStatus?: boolean } = {}) => JSON.parse(runRuntime(JSON.stringify({ ...request(), ...op }), deps(options)).stdout) as { result: Tickets & { ops?: string[] } }
  const items = [own(1, { status: 'Next' }), own(2, { epic: 'app#1' }), other(3, { epic: 'app#1' }), other(4), own(5, { status: 'Release' })]
  const writeCopy = () => {
    mkdirSync(shared, { recursive: true })
    writeFileSync(join(shared, 'board-k1.json'), JSON.stringify({ version: 1, key: 'k1', fetchedAt: NOW.toISOString(), board: { items, openIssues: [] } }))
  }
  beforeEach(() => {
    shared = mkdtempSync(join(tmpdir(), 'scrum-move-shared-'))
    process.env.SCRUM_SHARED_DIR = shared
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-move-')))
    written.length = 0
    writeCopy()
    saveSnapshot(p, snapshot(items.filter((item) => item.team === 'Harness')))
  })

  it('is listed by describe, and gives moveWith, only when the board can write Status', () => {
    const ops = (options: object) => call({ op: 'describe' }, options).result.ops ?? []
    assert.deepEqual([ops({}).includes('moveTicket'), ops({ canSetStatus: false }).includes('moveTicket')], [true, false])
    const withIt = call({ op: 'tickets' }).result
    assert.deepEqual(withIt.epics[0]?.children.map((child) => (child as { moveWith?: string }).moveWith), ['app#2', 'app#3'])
    assert.deepEqual([(withIt.epics[0] as { moveWith?: string }).moveWith, (withIt.withoutEpic[0] as { moveWith?: string }).moveWith], ['app#1', 'app#5'])
    const without = call({ op: 'tickets' }, { canSetStatus: false }).result
    assert.deepEqual(JSON.stringify(without).includes('moveWith'), false)
  })

  it('writes the board\'s name of each of the five statuses to a ticket the team lists, of any team, and answers {}', () => {
    // Each differs from the one before it (app#3 starts at Backlog), so each is written.
    for (const [status, name] of [['next', 'Next'], ['inProgress', 'In Progress'], ['release', 'Release'], ['done', 'Done'], ['backlog', 'Backlog']] as const) {
      written.length = 0
      assert.deepEqual(run({ target: 'app#3', status }).body, { result: {} })
      assert.deepEqual(written, [[3, name]], status)
    }
    assert.deepEqual(run({ target: 'app#2', status: 'next' }).body, { result: {} })
    assert.deepEqual(written.at(-1), [2, 'Next'])
  })

  it('writes nothing when the ticket already has that Status, and answers {}', () => {
    assert.deepEqual(run({ target: 'app#1', status: 'next' }).body, { result: {} })
    assert.deepEqual(run({ target: 'app#5', status: 'release' }).body, { result: {} })
    assert.deepEqual(written, [])
  })

  it('shows the new Status at once in the next tickets answer and in the board copies of the team and of the machine', () => {
    run({ target: 'app#2', status: 'inProgress' })
    run({ target: 'app#3', status: 'release' })
    const answer = call({ op: 'tickets' }).result
    assert.deepEqual(answer.epics[0]?.children.map((child) => [child.ref, child.status]), [['app#2', 'inProgress'], ['app#3', 'release']])
    assert.equal(loadSnapshot(p)?.items.find((item) => item.number === 2)?.status, 'In Progress')
    const copy = JSON.parse(readFileSync(join(shared, 'board-k1.json'), 'utf8')) as { board: { items: BoardItem[] } }
    assert.deepEqual(copy.board.items.map((item) => [item.number, item.status]), [[1, 'Next'], [2, 'In Progress'], [3, 'Release'], [4, 'Backlog'], [5, 'Release']])
  })

  it('refuses, as an unknown ticket, a ticket the team does not list and a reference it made up, and writes nothing', () => {
    for (const extra of [{ target: 'app#4' }, { target: 'app#99' }, { target: 'other#2' }]) {
      const { exitCode, body } = run(extra)
      assert.deepEqual([exitCode, body.error?.status], [1, 404], JSON.stringify(extra))
    }
    assert.deepEqual(written, [])
  })

  it('does not move, in either order of the board, a ticket of another owner\'s repository that has the same reference, and gives no moveWith for it', () => {
    for (const order of ['other first', 'own first']) {
      const same = [other(7, { repo: 'bob/app' }), own(7)]
      const board = order === 'other first' ? same : [...same].reverse()
      writeFileSync(join(shared, 'board-k1.json'), JSON.stringify({ version: 1, key: 'k1', fetchedAt: NOW.toISOString(), board: { items: board, openIssues: [] } }))
      written.length = 0
      const { exitCode, body } = run({ target: 'app#7', status: 'done' })
      assert.deepEqual([exitCode, body.error?.status, written], [1, 404, []], order)
      assert.equal(JSON.stringify(call({ op: 'tickets' }).result).includes('"moveWith":"app#7"'), false, order)
    }
  })

  it('answers 503, which the node retries, when the board cannot take it, cannot be written now, or has not been read; and leaves the copies as they were', () => {
    assert.equal(run({}, { canSetStatus: false }).body.error?.status, 503)
    const failed = run({}, { fail: true }).body.error
    assert.deepEqual([failed?.status, failed?.message], [503, 'could not set the Status: the board refused'])
    assert.equal(loadSnapshot(p)?.items.find((item) => item.number === 2)?.status, 'Backlog')
    process.env.SCRUM_SHARED_DIR = mkdtempSync(join(tmpdir(), 'scrum-move-empty-'))
    assert.equal(run({}).body.error?.status, 503)
  })
})
