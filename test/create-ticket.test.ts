import { spawn } from 'node:child_process'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTicketOf, parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { markOf } from '../src/agency-runtime/create-ticket.ts'
import { madeDirOf, madeLockOf } from '../src/agency-runtime/ticket-store.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import type { Config } from '../src/config.ts'
import type { IssueRef, Placement, TicketMaker } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, snapshot } from './helpers.ts'

const REPO = 'example-org/app'
const ID = '00112233445566778899aabbccddeeff'
const SECOND = '11112233445566778899aabbccddeeff'
const envelope = { runtime: 'agency-runtime/1', org: 'acme', team: 'app' }
type Answer = { result?: Record<string, unknown>; error?: { status: number; message: string } }

/** A tracker in memory: the issues of a repository, with what was done to each. The issues are the board: `forget()` drops the runtime's own files, never these. */
class Tracker implements TicketMaker {
  readonly issues: { repo: string; number: number; title: string; body: string }[] = []
  readonly placed: { issue: IssueRef; placement: Placement }[] = []
  /** Throws on the nth call of a step (1-based), once, as a tracker that failed. */
  failOn: { step: 'find' | 'create' | 'place'; call: number } | null = null
  private calls = { find: 0, create: 0, place: 0 }
  private fail(step: 'find' | 'create' | 'place'): void {
    this.calls[step] += 1
    if (this.failOn?.step === step && this.failOn.call === this.calls[step]) throw new Error(`the tracker failed at ${step}`)
  }
  /** The `since` of each look for a mark. */
  readonly looked: Date[] = []
  findMarked = (repo: string, mark: string, since: Date): IssueRef | null => {
    this.looked.push(since)
    this.fail('find')
    const hit = this.issues.find((one) => one.repo === repo && one.body.includes(mark))
    return hit === undefined ? null : { repo, number: hit.number }
  }
  createIssue = (repo: string, title: string, body: string): IssueRef => {
    this.fail('create')
    const number = 100 + this.issues.length
    this.issues.push({ repo, number, title, body })
    return { repo, number }
  }
  place = (issue: IssueRef, placement: Placement): void => {
    this.fail('place')
    this.placed.push({ issue, placement })
  }
}

describe('the createTicket op', () => {
  let p: Paths
  let tracker: Tracker
  let config: Config
  let maker: TicketMaker | null
  const stateDir = (): string => p.dir
  const deps = (on: Config = config): RuntimeDeps => ({ p, config: on, now: NOW, ports: fakePorts({ ticketMaker: maker }), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined, makeWaitMs: 60 })
  const run = (request: object, on?: Config): Answer => JSON.parse(runRuntime(JSON.stringify({ ...envelope, ...request }), deps(on)).stdout) as Answer
  const create = (extra: object = {}): Answer => run({ op: 'createTicket', id: ID, target: 'new', title: 'Fix the sign-in link', by: 'alice', byParticipant: 'Alice', ...extra })
  const tickets = (on?: Config): { createWith?: string; epics: { ref: string; createWith?: string }[] } => (run({ op: 'tickets' }, on) as { result: never }).result

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-create-ticket-')))
    tracker = new Tracker()
    maker = tracker
    config = { ...base, runtime: parseRuntime({ createTicket: { repo: REPO } }) } as Config
    saveSnapshot(p, snapshot([issue(1), issue(2, { epic: 'app#1' }), issue(3, { status: 'Done', state: 'CLOSED' }), issue(4), issue(5, { epic: 'app#4' }), issue(6, { epic: 'app#4', status: 'Done', state: 'CLOSED' })]))
  })

  describe('whether it is listed, and the places it gives', () => {
    it('is listed by describe only when runtime.createTicket names one of the team\'s repositories and the tracker can make a ticket', () => {
      const ops = (on?: Config): string[] => (run({ op: 'describe' }, on) as { result: { ops: string[] } }).result.ops
      assert.ok(ops().includes('createTicket'))
      assert.ok(!ops({ ...base, runtime: parseRuntime({}) } as Config).includes('createTicket'))
      assert.ok(!ops({ ...base, runtime: parseRuntime({ createTicket: { repo: 'example-org/elsewhere' } }) } as Config).includes('createTicket'))
      maker = null
      assert.ok(!ops().includes('createTicket'))
    })

    it('reads the setting as a repository and nothing else', () => {
      const read = (value: unknown): string | undefined => parseRuntime({ createTicket: value })?.createTicket?.repo
      assert.equal(read({ repo: REPO }), REPO)
      for (const bad of [{}, { repo: 'app' }, { repo: '' }, { repo: REPO, other: 1 }, REPO, null, [], { repo: ['a/b'] }]) assert.equal(read(bad), undefined, JSON.stringify(bad))
      assert.equal(createTicketOf({ ...base, runtime: parseRuntime({ createTicket: { repo: 'example-org/elsewhere' } }) } as Config), null)
    })

    it('gives a createWith on the answer and on each epic that is open, and never while the op is off', () => {
      const answer = tickets()
      assert.equal(answer.createWith, 'new')
      assert.deepEqual(answer.epics.map((epic) => [epic.ref, epic.createWith]), [['app#1', 'app#1'], ['app#4', 'app#4']])
      const off = tickets({ ...base, runtime: parseRuntime({}) } as Config)
      assert.deepEqual([off.createWith, off.epics.map((epic) => epic.createWith)], [undefined, [undefined, undefined]])
      maker = null
      assert.equal(tickets().createWith, undefined)
    })

    it('gives none for a closed epic', () => {
      saveSnapshot(p, snapshot([issue(1, { status: 'Done', state: 'CLOSED' }), issue(2, { epic: 'app#1', status: 'Done', state: 'CLOSED' })]))
      assert.deepEqual(tickets().epics.map((epic) => epic.createWith), [undefined])
    })
  })

  describe('what it makes', () => {
    it('makes one issue in the configured repository with the title trimmed and the id marked in its body, places it on the board, and answers its reference', () => {
      assert.deepEqual(create({ title: '  Fix the sign-in link  ' }), { result: { ref: 'app#100' } })
      assert.deepEqual(tracker.issues.map((one) => [one.repo, one.title]), [[REPO, 'Fix the sign-in link']])
      // The mark is a line of its own, whole: the line the look for it matches (an HTML comment, which the issue does not show).
      assert.ok(tracker.issues[0]?.body.split('\n').includes(`<!-- agency-ticket: ${ID} -->`))
      assert.equal(markOf(ID), `<!-- agency-ticket: ${ID} -->`)
      assert.deepEqual(tracker.placed, [{ issue: { repo: REPO, number: 100 }, placement: {} }])
    })

    it('puts the priority on the board and the epic as the parent when the place is an epic', () => {
      assert.deepEqual(create({ target: 'app#4', priority: 'high' }), { result: { ref: 'app#100' } })
      assert.deepEqual(tracker.placed[0]?.placement, { priority: 'high', parent: { repo: REPO, number: 4 } })
    })

    it('refuses a place it did not give, makes nothing, and writes no record', () => {
      for (const target of ['app#2', 'app#999', 'app#3', 'elsewhere', 'new2']) assert.deepEqual(create({ target }).error, { status: 404, message: 'no such place to make a ticket' }, target)
      assert.deepEqual(tracker.issues, [])
      assert.equal(existsSync(madeDirOf(stateDir())), false)
    })

    it('refuses a title, a priority, an id, a target or a by it cannot take with a 400, and makes nothing', () => {
      for (const changes of [{ title: '' }, { title: '   ' }, { title: 'a'.repeat(201) }, { title: 'two\nlines' }, { title: 'hid​den' }, { title: 7 }, { priority: 'none' }, { priority: 'urgent' }, { id: 'short' }, { id: ID.toUpperCase() }, { target: 'a b' }, { target: '' }, { by: 'Not An Id' }]) {
        assert.equal(create(changes).error?.status, 400, JSON.stringify(changes))
      }
      assert.equal(create({ title: 'a'.repeat(200) }).result?.ref, 'app#100')
      // The limit counts characters, not the units a string is stored in: 200 of a character that takes two is allowed.
      assert.equal(create({ id: SECOND, title: '\u{1F600}'.repeat(200) }).result?.ref, 'app#101')
      assert.equal(create({ id: '22222233445566778899aabbccddeeff', title: '\u{1F600}'.repeat(201) }).error?.status, 400)
      assert.equal(tracker.issues.length, 2)
    })

    it('is a 404 while it is off, and makes nothing', () => {
      assert.equal(create({}, ).error?.status, undefined)
      const off = { ...base, runtime: parseRuntime({}) } as Config
      assert.equal(run({ op: 'createTicket', id: SECOND, target: 'new', title: 'x', by: 'alice' }, off).error?.status, 404)
      maker = null
      assert.equal(create({ id: SECOND }).error?.status, 404)
      assert.equal(tracker.issues.length, 1)
    })

    it('is a 503 while the board has not been read, which the node retries, and makes nothing', () => {
      p = paths(mkdtempSync(join(tmpdir(), 'scrum-create-ticket-')))
      assert.equal(create().error?.status, 503)
      assert.deepEqual(tracker.issues, [])
    })
  })

  describe('at most one ticket for an id', () => {
    it('answers the same reference and makes nothing when the same id comes again', () => {
      const first = create()
      assert.deepEqual(create(), first)
      assert.deepEqual(create({ title: 'Another title for the same envelope' }), first)
      assert.equal(tracker.issues.length, 1)
      assert.equal(tracker.placed.length, 1)
    })

    it('looks back as far as an envelope can have been signed: 7 days and 5 minutes, and a little more', () => {
      create()
      const back = NOW.getTime() - (tracker.looked[0]?.getTime() ?? 0)
      assert.ok(back >= (7 * 24 * 60 + 5) * 60_000, `${back}`)
      assert.ok(back <= 8 * 24 * 60 * 60_000, `${back}`)
    })

    it('makes a ticket for each id', () => {
      assert.deepEqual([create().result?.ref, create({ id: SECOND }).result?.ref], ['app#100', 'app#101'])
    })

    it('does not make a second one when the runtime\'s own files are lost: the mark on the board is the record', () => {
      const first = create()
      rmSync(madeDirOf(stateDir()), { recursive: true, force: true })
      assert.equal(existsSync(madeDirOf(stateDir())), false)
      assert.deepEqual(create(), first)
      assert.equal(tracker.issues.length, 1)
      // The look found the issue, and the rest was done again, which is harmless: each step may already be done.
      assert.equal(tracker.placed.length, 2)
    })

    it('does not make a second one when the first call died after the issue was made and before it was noted', () => {
      tracker.failOn = { step: 'place', call: 1 }
      const failed = create()
      assert.equal(failed.error?.status, 503)
      assert.equal(tracker.issues.length, 1)
      assert.equal(existsSync(join(madeDirOf(stateDir()), `${ID}.json`)), false)
      assert.deepEqual(create(), { result: { ref: 'app#100' } })
      assert.equal(tracker.issues.length, 1)
      assert.deepEqual(tracker.placed.map((one) => one.issue.number), [100])
    })

    it('is a 503 when the look for the mark fails, and makes nothing, since absence is never guessed', () => {
      tracker.failOn = { step: 'find', call: 1 }
      assert.equal(create().error?.status, 503)
      assert.deepEqual(tracker.issues, [])
      assert.deepEqual(create(), { result: { ref: 'app#100' } })
    })

    it('is a 503 when the issue cannot be made, and a retry makes it once', () => {
      tracker.failOn = { step: 'create', call: 1 }
      assert.equal(create().error?.status, 503)
      assert.deepEqual(tracker.issues, [])
      assert.deepEqual(create(), { result: { ref: 'app#100' } })
      assert.equal(tracker.issues.length, 1)
    })

    it('serialises the calls for one id: a call that comes while the first still works waits for it and, when it does not finish in time, is a 503 that made nothing', () => {
      mkdirSync(madeDirOf(stateDir()), { recursive: true })
      // The lock is held by a process that runs (this process's parent), as the first call is in the runtime's server or in a node child.
      writeFileSync(madeLockOf(stateDir(), ID), String(process.ppid))
      const started = Date.now()
      assert.deepEqual(create().error, { status: 503, message: 'the same ticket is being made; ask again' })
      assert.ok(Date.now() - started >= 50, 'it waited')
      assert.deepEqual(tracker.issues, [])
      assert.equal(create({ id: SECOND }).result?.ref, 'app#100')
      rmSync(madeLockOf(stateDir(), ID))
      assert.equal(create().result?.ref, 'app#101')
    })

    it('waits for a first call in another process and answers the reference it made, making nothing', async () => {
      const dir = madeDirOf(stateDir())
      mkdirSync(dir, { recursive: true })
      const made = JSON.stringify({ id: ID, ref: 'app#321', madeAt: NOW.toISOString() })
      const script = `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(madeLockOf(stateDir(), ID))}, String(process.pid)); console.log('ready'); setTimeout(() => { fs.writeFileSync(${JSON.stringify(join(dir, `${ID}.json`))}, ${JSON.stringify(made)}); fs.rmSync(${JSON.stringify(madeLockOf(stateDir(), ID))}) }, 400)`
      const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
      await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()))
      const slow: RuntimeDeps = { ...deps(), makeWaitMs: 5000 }
      const started = Date.now()
      const answer = JSON.parse(runRuntime(JSON.stringify({ ...envelope, op: 'createTicket', id: ID, target: 'new', title: 'x', by: 'alice' }), slow).stdout) as Answer
      assert.deepEqual(answer, { result: { ref: 'app#321' } })
      assert.ok(Date.now() - started >= 200, 'it waited for the first call')
      assert.deepEqual(tracker.issues, [])
    })
  })

  describe('the record', () => {
    it('holds the reference and no title, is the harness\'s alone, and is dropped after 8 days', () => {
      create({ title: 'confidential-title' })
      const dir = madeDirOf(stateDir())
      const name = `${ID}.json`
      assert.ok(!readFileSync(join(dir, name), 'utf8').includes('confidential'))
      assert.equal(statSync(dir).mode & 0o777, 0o700)
      assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600)
      // 7 days and 6 minutes is the longest a copy of the envelope can still arrive, so the record is kept then.
      const late = new Date(NOW.getTime() - (7 * 24 * 60 + 6) * 60_000)
      utimesSync(join(dir, name), late, late)
      create({ id: SECOND })
      assert.deepEqual(readdirSync(dir).filter((one) => one.endsWith('.json')).toSorted(), [`${ID}.json`, `${SECOND}.json`])
      const old = new Date(NOW.getTime() - 9 * 86_400_000)
      utimesSync(join(dir, name), old, old)
      create({ id: SECOND })
      assert.deepEqual(readdirSync(dir).filter((one) => one.endsWith('.json')), [`${SECOND}.json`])
    })

    it('survives a restart of the runtime: a new process with the same state directory answers the same without asking the board', () => {
      const first = create()
      p = paths(p.dir)
      let looked = 0
      const find = tracker.findMarked
      tracker.findMarked = (...args: [string, string, Date]) => (looked++, find(...args))
      assert.deepEqual(create(), first)
      assert.equal(looked, 0)
    })
  })
})
