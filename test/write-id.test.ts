import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { parseRuntimeRequest } from '../src/agency-runtime/request.ts'
import type { RuntimeInput } from '../src/agency-runtime/types.ts'
import { writeOnce, type KeyedWrite } from '../src/agency-runtime/write-id.ts'
import { digestOf, lockPathOf, putRecord, readRecord } from '../src/agency-runtime/write-store.ts'
import type { Config } from '../src/config.ts'
import { readRequest, readRequests, writeRequest } from '../src/requests/store.ts'
import { paths, type Paths } from '../src/store.ts'
import { deliverQueued } from '../src/talk/deliver.ts'
import { readFeed } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, queue, talkConfig, world, type World } from './talk-fixture.ts'

const envelope = { runtime: 'agency-runtime/1', org: 'acme', team: 'app' }
const WID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const MESSAGE = '00112233445566778899aabbccddeeff'
type Answer = { result?: Record<string, unknown>; error?: { status: number; message: string } }

const ask = (extra: object = {}) => ({ ...envelope, op: 'ask', from: 'SWE1', kind: 'question', title: 'Which port?', context: 'The tests need a free port.', options: [], writeId: WID, ...extra })

describe('writeId: a write sent again is answered the same and written once', () => {
  let p: Paths
  let w: World
  let config: Config
  let waitMs: number | undefined
  const writes = (): string => join(p.dir, 'writes')
  const talk = (): string => join(p.dir, 'talk')
  const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined, ...(waitMs === undefined ? {} : { writeWaitMs: waitMs }) })
  const run = (request: object): Answer => JSON.parse(runRuntime(JSON.stringify(request), deps()).stdout) as Answer
  const filedBy = (extra: object = {}): string => {
    const { result, error } = run(ask({ writeId: undefined, ...extra }))
    assert.equal(typeof result?.id, 'string', error?.message)
    return result?.id as string
  }
  const reply = (id: string, extra: object = {}): Answer => run({ ...envelope, op: 'reply', request: id, from: 'SWE1', text: 'Port 4100 works.', writeId: WID, ...extra })
  const close = (id: string, extra: object = {}): Answer => run({ ...envelope, op: 'close', request: id, from: 'SWE1', note: 'Used 4100.', writeId: WID, ...extra })
  /** A request the owner has answered, so the team may reply to and close it. */
  const answered = (): string => {
    const id = filedBy()
    const stored = readRequest(p, id)!
    writeRequest(p, { ...stored, waiting: 'team' })
    return id
  }
  /** What the request's digest is for a call, as the runtime reads it. */
  const digestFor = (request: object): string => digestOf(parseRuntimeRequest(JSON.stringify(request)) as RuntimeInput)
  /** A lock held by a process that runs (this process's parent), as another process in the middle of a write holds it. */
  const holdLock = (path: string): void => {
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
    writeFileSync(path, String(process.ppid))
  }
  const mkdirWrites = (): void => {
    mkdirSync(writes(), { recursive: true, mode: 0o700 })
  }

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-write-id-')))
    w = world()
    config = talkConfig(baseConfig, w)
    waitMs = 50
  })

  it('is listed in describe\'s features', () => {
    assert.deepEqual(run({ ...envelope, op: 'describe' }).result?.features, ['writeId', 'figures', 'needsMembers', 'needsMembersBelow', 'workingSettings', 'ticketsElsewhere'])
  })

  describe('the form', () => {
    it('is 16 to 64 characters of a-z, 0-9 and "-", and anything else is a 400 for each of the four writes', () => {
      const calls = (writeId: unknown): object[] => [ask({ writeId }), { ...envelope, op: 'reply', request: 'r-20261101-000000-abcd', from: 'SWE1', text: 'x', writeId }, { ...envelope, op: 'close', request: 'r-20261101-000000-abcd', from: 'SWE1', writeId }, { ...envelope, op: 'talkReply', inReplyTo: MESSAGE, from: 'SWE1', text: 'x', writeId }]
      for (const bad of ['short', 'a'.repeat(15), 'a'.repeat(65), WID.toUpperCase(), `${WID}_`, 'a'.repeat(15) + ' ', 7, true, {}]) {
        for (const request of calls(bad)) assert.equal(run(request).error?.status, 400, `${JSON.stringify(bad)} ${JSON.stringify(request)}`)
      }
      for (const ok of ['a'.repeat(16), 'a'.repeat(64), '0123456789abcdef-0123456789abcdef']) assert.notEqual(run(ask({ writeId: ok, to: 'Nobody' })).error?.status, 400)
      assert.equal(readdirSync(writes()).length, 3)
    })

    it('counts a null as no key, and a write with no key is written every time', () => {
      assert.equal(typeof run(ask({ writeId: null })).result?.id, 'string')
      assert.equal(existsSync(writes()), false)
      assert.notEqual(filedBy(), filedBy())
      assert.equal(readRequests(p).length, 3)
    })
  })

  describe('the same write twice', () => {
    it('ask: answers the first request\'s id and files one request', () => {
      const first = run(ask())
      assert.match(String(first.result?.id), /^r-\d{8}-\d{6}-[a-z0-9]{4}$/)
      assert.deepEqual(run(ask()), first)
      assert.equal(readRequests(p).length, 1)
    })

    it('reply: answers {} and adds one reply, whatever became of the request since', () => {
      const id = answered()
      assert.deepEqual(reply(id), { result: {} })
      const thread = readRequest(p, id)!.messages.length
      writeRequest(p, { ...readRequest(p, id)!, waiting: 'team' })
      assert.deepEqual(close(id, { writeId: OTHER }), { result: {} })
      // The request is closed now, which a new reply would be refused for (409), and the first answer is still what is told.
      assert.equal(reply(id, { writeId: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', text: 'Another.' }).error?.status, 409)
      assert.deepEqual(reply(id), { result: {} })
      assert.equal(readRequest(p, id)!.messages.length, thread + 0)
    })

    it('close: answers {} and closes once; the second is not the 409 "closed already" a new close would get', () => {
      const id = answered()
      assert.deepEqual(close(id), { result: {} })
      assert.equal(close(id, { writeId: OTHER }).error?.status, 409)
      assert.deepEqual(close(id), { result: {} })
    })

    it('talkReply: answers the same and makes one entry in the conversation, where a new reply is the 409 "answered already"', () => {
      queue(w, talk(), [{ id: MESSAGE }])
      deliverQueued(talk(), config, 'SWE1', NOW, 's1')
      const call = (extra: object = {}): Answer => run({ ...envelope, op: 'talkReply', inReplyTo: MESSAGE, from: 'SWE1', text: 'The page is done.', writeId: WID, ...extra })
      assert.deepEqual(call(), { result: {} })
      assert.deepEqual(call(), { result: {} })
      assert.equal(call({ writeId: OTHER }).error?.status, 409)
      assert.equal(readFeed(talk()).filter((entry) => entry.kind === 'reply').length, 1)
    })

    it('a refusal is answered again as it was: the same status and message, and nothing is written', () => {
      const first = run(ask({ to: 'Nobody' }))
      assert.deepEqual(first.error, { status: 404, message: 'no such addressee in this team' })
      assert.deepEqual(run(ask({ to: 'Nobody' })), first)
      assert.equal(readRequests(p).length, 0)
      const missing = reply('r-20261101-000000-abcd', { writeId: OTHER })
      assert.equal(missing.error?.status, 404)
      assert.deepEqual(reply('r-20261101-000000-abcd', { writeId: OTHER }), missing)
    })

    it('a write under another key is a write of its own', () => {
      assert.notEqual(run(ask()).result?.id, run(ask({ writeId: OTHER })).result?.id)
      assert.equal(readRequests(p).length, 2)
    })
  })

  describe('another write under the same key', () => {
    it('is 409 "writeId reused" for another input, another from, another team and another op, and the first is left as it was', () => {
      const first = run(ask())
      const before = readFileSync(join(writes(), `${WID}.json`), 'utf8')
      for (const changes of [{ title: 'Which host?' }, { from: 'SWE2' }, { team: 'web' }, { context: 'Another.' }]) {
        assert.deepEqual(run(ask(changes)).error, { status: 409, message: 'writeId reused' }, JSON.stringify(changes))
      }
      assert.deepEqual(run({ ...envelope, op: 'close', request: String(first.result?.id), from: 'SWE1', writeId: WID }).error, { status: 409, message: 'writeId reused' })
      assert.equal(readFileSync(join(writes(), `${WID}.json`), 'utf8'), before)
      assert.equal(readRequests(p).length, 1)
      assert.deepEqual(run(ask()), first)
    })

    it('is told from the same input whatever order the fields came in', () => {
      const first = run(ask({ options: [{ key: 'a', text: 'Yes' }], kind: 'proposal' }))
      const { options, kind, ...rest } = ask({ options: [{ text: 'Yes', key: 'a' }], kind: 'proposal' }) as Record<string, unknown>
      assert.deepEqual(run({ kind, options, ...rest }), first)
    })
  })

  describe('a 503 is not an answer', () => {
    it('leaves no record, and the same write may be sent again', () => {
      const id = answered()
      const lock = join(p.dir, 'requests', `${id}.lock`)
      holdLock(lock)
      assert.equal(reply(id).error?.status, 503)
      assert.equal(existsSync(join(writes(), `${WID}.json`)), false)
      rmSync(lock)
      assert.deepEqual(reply(id), { result: {} })
      assert.equal(readRecord(writes(), WID) !== null, true)
    })
  })

  describe('a write that throws', () => {
    const throwing = (raw: object): boolean => {
      mkdirWrites()
      try {
        writeOnce(parseRuntimeRequest(JSON.stringify(raw)) as KeyedWrite, deps(), () => {
          throw new Error('the store cannot be written')
        })
        return false
      } catch {
        return true
      }
    }

    it('is no answer: a write that is not an ask leaves no record, so the same write is run again', () => {
      assert.equal(throwing({ ...envelope, op: 'reply', request: 'r-20261101-000000-abcd', from: 'SWE1', text: 'x', writeId: WID }), true)
      assert.equal(readRecord(writes(), WID), null)
      const id = answered()
      assert.deepEqual(reply(id), { result: {} })
    })

    it('an ask keeps its started record, which names the request, so a retry files one request under that id', () => {
      assert.equal(throwing(ask()), true)
      const record = readRecord(writes(), WID) as { state: string; plan?: { id: string } }
      assert.equal(record.state, 'started')
      assert.match(record.plan?.id ?? '', /^r-\d{8}-\d{6}-[a-z0-9]{4}$/)
      assert.deepEqual(run(ask()), { result: { id: record.plan?.id } })
      assert.deepEqual(readRequests(p).map((one) => one.id), [record.plan?.id])
      assert.deepEqual(run(ask()), { result: { id: record.plan?.id } })
    })
  })

  describe('while the first call still runs', () => {
    it('the second waits for it and, when it is not done in time, is 503 and writes nothing', () => {
      holdLock(lockPathOf(writes(), WID))
      assert.deepEqual(run(ask()).error, { status: 503, message: 'the same write is still running' })
      assert.equal(readRequests(p).length, 0)
      rmSync(lockPathOf(writes(), WID))
      assert.equal(typeof run(ask()).result?.id, 'string')
    })
  })

  describe('a first call in another process', () => {
    it('is waited for, and the second answers what it answered without writing', async () => {
      waitMs = 5000
      const request = ask()
      mkdirWrites()
      const id = 'r-20261101-000000-abcd'
      const record = JSON.stringify({ writeId: WID, digest: digestFor(request), at: NOW.toISOString(), state: 'done', plan: { id }, answer: { result: { id } } })
      const script = `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(lockPathOf(writes(), WID))}, String(process.pid)); console.log('ready'); setTimeout(() => { fs.writeFileSync(${JSON.stringify(join(writes(), `${WID}.json`))}, ${JSON.stringify(record)}); fs.rmSync(${JSON.stringify(lockPathOf(writes(), WID))}) }, 400)`
      const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
      await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()))
      const started = Date.now()
      assert.deepEqual(run(request), { result: { id } })
      assert.ok(Date.now() - started >= 200, 'it waited for the first call')
      assert.equal(readRequests(p).length, 0)
    })
  })

  describe('a run that is gone before it answered', () => {
    it('an ask whose request was filed is answered with its id, and is not filed again', () => {
      const request = ask()
      const id = 'r-20261101-000000-abcd'
      mkdirWrites()
      putRecord(writes(), { writeId: WID, digest: digestFor(request), at: NOW.toISOString(), state: 'started', plan: { id } })
      writeRequest(p, { ...readRequest(p, filedBy())!, id, title: 'Filed by the first run' })
      assert.deepEqual(run(request), { result: { id } })
      assert.equal(readRequests(p).length, 2)
      assert.equal(readRequest(p, id)?.title, 'Filed by the first run')
      assert.equal(readRecord(writes(), WID) !== null && (readRecord(writes(), WID) as { state: string }).state, 'done')
    })

    it('an ask whose request was not filed is run, under the id it had chosen', () => {
      const request = ask()
      const id = 'r-20261101-000000-abcd'
      mkdirWrites()
      putRecord(writes(), { writeId: WID, digest: digestFor(request), at: NOW.toISOString(), state: 'started', plan: { id } })
      assert.deepEqual(run(request), { result: { id } })
      assert.equal(readRequest(p, id)?.from, 'SWE1')
      assert.deepEqual(run(request), { result: { id } })
      assert.equal(readRequests(p).length, 1)
    })

    it('any other write is 503 and not run, since nothing says whether it was done', () => {
      const id = answered()
      const request = { ...envelope, op: 'reply', request: id, from: 'SWE1', text: 'Port 4100 works.', writeId: WID }
      mkdirWrites()
      putRecord(writes(), { writeId: WID, digest: digestFor(request), at: NOW.toISOString(), state: 'started' })
      const thread = readRequest(p, id)!.messages.length
      assert.equal(run(request).error?.status, 503)
      assert.equal(readRequest(p, id)!.messages.length, thread)
      assert.equal((readRecord(writes(), WID) as { state: string }).state, 'started')
    })

    it('a record that cannot be read is 503 and the write is not run', () => {
      mkdirWrites()
      writeFileSync(join(writes(), `${WID}.json`), '{ not json')
      assert.equal(run(ask()).error?.status, 503)
      assert.equal(readRequests(p).length, 0)
    })
  })

  describe('the store', () => {
    it('holds no text of what the agent wrote, and is the harness\'s alone: the directory 0700 and the files 0600', () => {
      const id = answered()
      run(ask({ title: 'Which secret-port?', context: 'confidential-context' }))
      reply(id, { writeId: OTHER, text: 'confidential-reply' })
      writeRequest(p, { ...readRequest(p, id)!, waiting: 'team' })
      close(id, { writeId: 'ffffffffffffffffffffffffffffffff', note: 'confidential-note' })
      const files = readdirSync(writes())
      assert.ok(files.length >= 3)
      for (const name of files) {
        const text = readFileSync(join(writes(), name), 'utf8')
        for (const secret of ['secret-port', 'confidential', 'Port 4100', 'Used 4100', 'tests need']) assert.ok(!text.includes(secret), `${name} holds ${secret}`)
        if (name.endsWith('.json')) assert.equal(statSync(join(writes(), name)).mode & 0o777, 0o600, name)
      }
      assert.equal(statSync(writes()).mode & 0o777, 0o700)
    })

    it('survives a restart of the runtime: a new process with the same state directory answers the same', () => {
      const first = run(ask())
      p = paths(p.dir)
      assert.deepEqual(run(ask()), first)
      assert.equal(readRequests(p).length, 1)
    })

    it('drops a record after a day and keeps one a few hours old', () => {
      mkdirWrites()
      const at = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
      putRecord(writes(), { writeId: WID, digest: 'x', at: at(25), state: 'done', answer: { result: {} } })
      putRecord(writes(), { writeId: OTHER, digest: 'x', at: at(3), state: 'done', answer: { result: {} } })
      assert.equal(typeof run(ask({ writeId: 'cccccccccccccccccccccccccccccccc' })).result?.id, 'string')
      assert.equal(readRecord(writes(), WID), null)
      assert.notEqual(readRecord(writes(), OTHER), null)
    })
  })
})
