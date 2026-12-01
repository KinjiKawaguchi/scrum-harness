import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { requestCommand } from '../src/requests/command.ts'
import { parseNewRequest } from '../src/requests/model.ts'
import { readRequest, readRequests, requestsDir, REQUEST_BUSY, writeRequest } from '../src/requests/store.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

const ID = 'r-20261008-050000-q1q1'
const DEAD = 2147483646
const envelope = { runtime: 'agency-runtime/1', org: 'acme', team: 'app' }
type Answer = { result?: unknown; error?: { status: number; message: string } }

let p: Paths
const deps = (): RuntimeDeps => ({ p, config, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
const run = (request: object): Answer => JSON.parse(runRuntime(JSON.stringify({ ...envelope, ...request }), deps()).stdout) as Answer
const answer = () => run({ op: 'decide', decision: { kind: 'answer', target: ID, by: 'alice', byParticipant: 'owner', payload: { text: 'SQLite is enough.', choice: 'a' } } })
const lockPath = (): string => join(requestsDir(p), `${ID}.lock`)
const texts = (): readonly string[] => (readRequest(p, ID)?.messages ?? []).map((message) => message.text)

beforeEach(() => {
  p = paths(mkdtempSync(join(tmpdir(), 'scrum-request-lock-')))
  const filed = parseNewRequest({ title: 'Which database?', options: [{ key: 'a', text: 'SQLite' }, { key: 'b', text: 'PostgreSQL' }] }, 'TechLead', NOW, ID)
  if (!filed.ok) throw new Error(filed.message)
  writeRequest(p, filed.value)
})

describe('two writers of one request at the same moment', () => {
  it('keep both changes: an answer that arrives while a reply is between its read and its write waits for it, and is not taken away', async () => {
    const child = spawn(process.execPath, ['--no-warnings', join(import.meta.dirname, 'fixtures', 'slow-request-reply.ts'), p.dir, ID, '400'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve))
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve())
      child.once('error', reject)
      void exited.then(() => reject(new Error('the reply ended before it read')))
    })
    assert.deepEqual(answer(), { result: {} })
    assert.equal(await exited, 0)
    const stored = readRequest(p, ID)
    assert.equal(stored?.waiting, 'team')
    assert.ok(texts().includes('Port 4100 works.'), 'the reply is kept')
    assert.ok(texts().some((text) => text.includes('SQLite is enough.')), 'the answer is kept')
    assert.equal(existsSync(lockPath()), false)
  })
})

describe('a request whose lock another live process holds', () => {
  beforeEach(() => writeFileSync(lockPath(), String(process.ppid)))
  const unchanged = (): void => assert.deepEqual(readRequest(p, ID)?.messages, [])

  it('is not answered by the node, which is told to try again, and nothing is written', () => {
    const response = answer()
    assert.equal(response.error?.status, 503)
    assert.equal(response.error?.message, REQUEST_BUSY)
    unchanged()
  })

  it('is not replied to or closed through the ops, which answer 503, and nothing is written', () => {
    assert.equal(run({ op: 'reply', request: ID, from: 'TechLead', text: 'More.' }).error?.status, 503)
    assert.equal(run({ op: 'close', request: ID, from: 'TechLead' }).error?.status, 503)
    unchanged()
    assert.equal(readRequest(p, ID)?.waiting, 'owner')
  })

  it('is not changed by the command, which says to run it again, and nothing is written', () => {
    const text = requestCommand(p, ['reply', ID], { from: 'TechLead', text: 'More.' }, '', NOW)
    assert.match(text, /run the command again/)
    assert.match(requestCommand(p, ['close', ID], {}, '', NOW), /run the command again/)
    unchanged()
  })
})

describe('the lock', () => {
  it('is taken over from a holder that died, and let go after the write', () => {
    writeFileSync(lockPath(), String(DEAD))
    assert.deepEqual(answer(), { result: {} })
    assert.equal(existsSync(lockPath()), false)
    assert.equal(existsSync(`${lockPath()}.takeover`), false)
  })

  it('is let go after a refusal too, and the lock file is not read as a request', () => {
    assert.equal(run({ op: 'reply', request: ID, from: 'SWE1', text: 'Not mine.' }).error?.status, 403)
    assert.equal(existsSync(lockPath()), false)
    writeFileSync(lockPath(), String(process.ppid))
    assert.deepEqual(readRequests(p).map((one) => one.id), [ID])
  })

  it('is let go after a command change', () => {
    requestCommand(p, ['reply', ID], { from: 'TechLead', text: 'More.' }, '', NOW)
    assert.equal(existsSync(lockPath()), false)
    assert.deepEqual(texts().slice(-1), ['More.'])
  })

  it('is not taken for a request id that is not one, which the command answers as no such request', () => {
    assert.match(requestCommand(p, ['reply', '../x'], { from: 'TechLead', text: 'More.' }, '', NOW), /no such request/)
  })
})
