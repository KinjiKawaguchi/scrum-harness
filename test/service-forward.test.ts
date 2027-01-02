/** The session's side of a command that the service account carries out, and the one adapter that reaches it. No test here runs `sudo`. */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sudoServiceEntry, type RunSudo } from '../src/adapters/sudo/service-entry.ts'
import type { ServiceAnswer } from '../src/ports/service-entry.ts'
import { forwarded, type Forwarding } from '../src/view/forward.ts'

const ME = process.getuid?.() ?? 0
const SERVICE = ME + 1

/** A machine with the file of root, written by this account, which the test names as one that is believed. */
function machine(serviceUid: number) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-forward-')))
  const [stateRoot, viewRoot, dropRoot] = ['state', 'view', 'drop'].map((name) => join(top, name)) as [string, string, string]
  mkdirSync(stateRoot)
  const path = join(top, 'view.json')
  writeFileSync(path, JSON.stringify({ stateRoot, viewRoot, dropRoot, serviceUid }))
  return { top, stateDir: join(stateRoot, 'loom'), marker: { path, owners: [ME] } }
}

function asked(change: Partial<Forwarding> = {}, answer: ServiceAnswer = { kind: 'answered', status: 0, stdout: 'done\n', stderr: '' }) {
  const m = machine(SERVICE)
  const calls: unknown[] = []
  const given: Forwarding = {
    marker: m.marker,
    stateDir: m.stateDir,
    uid: ME,
    name: 'Alice',
    entryOf: (uid) => ({ call: (words, input) => (calls.push([uid, words, input]), answer) }),
    ...change,
  }
  return { calls, given }
}

const ACK = ['B-BLOCK-STALE', 'app#1']
const FLAGS = { for: '2h', reason: 'waits for the review' }

describe('a command of a team that is judged from a copy', () => {
  it('goes to the service account under the name of the session, with what is written in words on standard input', () => {
    const { calls, given } = asked()
    assert.deepEqual(forwarded('ack', ACK, { ...FLAGS, as: 'Bob', caller: 'Bob', team: 'other' }, given), { status: 0, out: 'done\n', err: '' })
    assert.deepEqual(calls, [[SERVICE, ['ack', '--team', 'loom', '--caller', 'Alice', ...ACK, '--for', '2h'], '{"reason":"waits for the review"}']])
  })

  it('is not asked for without a name, and the person is told how to run it', () => {
    for (const name of [undefined, '']) {
      const { calls, given } = asked({ name })
      const said = forwarded('ack', ACK, FLAGS, given)
      assert.equal(said?.status, 1)
      assert.match(said?.err ?? '', /^Nothing is done: .*SCRUM_NAME.*administrator/)
      assert.deepEqual(calls, [])
    }
  })

  it('that only reads goes without a name, and says nothing of what was carried out', () => {
    for (const name of [undefined, '', 'Alice']) {
      const { calls, given } = asked({ name })
      assert.deepEqual(forwarded('acks', [], {}, given), { status: 0, out: 'done\n', err: '' })
      assert.deepEqual(calls, [[SERVICE, ['acks', '--team', 'loom'], '']])
    }
    const of = (answer: ServiceAnswer) => forwarded('acks', [], {}, asked({}, answer).given)
    assert.deepEqual(of({ kind: 'cut' }), { status: 1, out: '', err: 'scrum: the service account did not answer.\n' })
    assert.deepEqual(of({ kind: 'answered', status: 1, stdout: '', stderr: 'said\n' }), { status: 1, out: '', err: 'said\n' })
  })

  it('is not asked for when a part of it is missing', () => {
    const { calls, given } = asked()
    for (const [positional, flags] of [[['B-BLOCK-STALE'], FLAGS], [ACK, { for: '2h' }], [ACK, { reason: 'x' }], [ACK, { for: true, reason: 'x' }]] as const) {
      assert.equal(forwarded('ack', positional, flags, given)?.status, 2)
    }
    assert.deepEqual(calls, [])
  })

  it('is carried out here by the account that writes the copies, where there is no copy, and where the command is not one that is sent', () => {
    const { calls, given } = asked()
    assert.equal(forwarded('ack', ACK, FLAGS, { ...given, uid: SERVICE }), null)
    assert.equal(forwarded('ack', ACK, FLAGS, { ...given, stateDir: tmpdir() }), null)
    assert.equal(forwarded('ack', ACK, FLAGS, { ...given, marker: { path: join(tmpdir(), 'none.json'), owners: [] } }), null)
    for (const command of ['lint', 'constructor', 'help']) assert.equal(forwarded(command, [], {}, given), null)
    assert.deepEqual(calls, [])
  })

  it('does nothing where the file of root cannot be believed', () => {
    const { calls, given } = asked()
    writeFileSync(given.marker.path, '{')
    assert.match(forwarded('ack', ACK, FLAGS, given)?.err ?? '', /^Nothing is done: /)
    assert.deepEqual(calls, [])
  })

  it('says that it is unknown whether it was carried out, unless it was refused before it ran or answered that it ran', () => {
    const answered = (status: number): ServiceAnswer => ({ kind: 'answered', status, stdout: '', stderr: 'said\n' })
    const of = (answer: ServiceAnswer) => forwarded('ack', ACK, FLAGS, asked({}, answer).given)
    for (const answer of [{ kind: 'cut' } as const, answered(1), answered(137)]) assert.match(of(answer)?.err ?? '', /whether the command was carried out is unknown/, JSON.stringify(answer))
    for (const status of [0, 2]) assert.deepEqual(of(answered(status)), { status, out: '', err: 'said\n' })
  })

  it('is sent on by `cli.ts` before it reads the configuration, and asks nothing without a name', () => {
    const m = machine(SERVICE)
    const preload = join(m.top, 'marker.mjs')
    const source = (path: string): string => new URL(`../src/${path}`, import.meta.url).href
    writeFileSync(preload, `import { VIEW_MARKER } from '${source('view/marker.ts')}'\nObject.assign(VIEW_MARKER, ${JSON.stringify(m.marker)})\n`)
    const env = { PATH: '/nowhere', HOME: m.top, SCRUM_STATE_DIR: m.stateDir }
    const done = spawnSync(process.execPath, ['--no-warnings', '--import', pathToFileURL(preload).href, fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'ack', ...ACK, '--for', '2h', '--reason', 'x'], { env, encoding: 'utf8', timeout: 60_000 })
    assert.equal(done.status, 1, done.stdout)
    assert.match(done.stderr, /^Nothing is done: .*SCRUM_NAME/)
    // Nothing else of the command line ran, the writing of the copy after a command among it.
    assert.equal(done.stderr.split('\n').length, 2, done.stderr)
    assert.ok(!existsSync(m.stateDir))
  })
})

describe('the call of the entry point through sudo', () => {
  const calling = (done: ReturnType<RunSudo>) => {
    const runs: unknown[] = []
    const answer = sudoServiceEntry(900, (program, args, input) => (runs.push([program, args, input]), done)).call(['ack', '--team', 'loom'], '{}')
    return { runs, answer }
  }

  it('names the account by its number and the placed program by its path', () => {
    const { runs, answer } = calling({ status: 0, stdout: 'done\n', stderr: '' })
    assert.deepEqual(runs, [['/usr/bin/sudo', ['-n', '-u', '#900', '/usr/local/libexec/scrum-harness/current/bin/scrum-service', 'ack', '--team', 'loom'], '{}']])
    assert.deepEqual(answer, { kind: 'answered', status: 0, stdout: 'done\n', stderr: '' })
  })

  it('has no answer when it was stopped, by a signal or by the time it had', () => {
    assert.deepEqual(calling({ status: null, stdout: '', stderr: '' }).answer, { kind: 'cut' })
    assert.deepEqual(calling({ status: 0, stdout: 'part', stderr: '', error: new Error('ETIMEDOUT') }).answer, { kind: 'cut' })
  })
})
