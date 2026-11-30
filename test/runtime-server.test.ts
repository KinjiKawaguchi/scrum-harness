import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { replaceFile, tryLock } from '../src/store.ts'
import { posixCksum } from '../src/runtime-socket.ts'
import { once } from 'node:events'
import { lockPathOf, newestMtime, requestStop, serveRuntime, serveThenSucceed, startSuccessor, stopMarkOf, type RuntimeServerOptions } from '../src/runtime-server.ts'
import { writeMetricsState } from './fixtures/metrics-state.ts'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))

/** What a client sends over the socket, and what comes back until the server closes the connection. */
function ask(socket: string, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = connect(socket)
    let received = ''
    client.setEncoding('utf8')
    client.on('data', (chunk: string) => (received += chunk))
    client.on('close', () => resolve(received))
    client.on('error', reject)
    client.on('connect', () => client.write(text))
  })
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function untilListening(socket: string): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    if (existsSync(socket)) return
    await wait(50)
  }
  throw new Error('the server did not listen')
}

describe('the runtime server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-rt-server-'))
  const stateDir = join(dir, 'state')
  mkdirSync(stateDir)
  writeFileSync(join(stateDir, 'config.json'), '{}')
  let n = 0
  const socket = (): string => join(dir, `s${(n += 1)}.sock`)

  function start(socketPath: string, overrides: Partial<RuntimeServerOptions> = {}) {
    const calls: { stateDir: string; input: string }[] = []
    const ended = serveRuntime({ socketPath, answer: (state, input) => (calls.push({ stateDir: state, input }), `{"result":${JSON.stringify(input.length)}}\n`), sourceStamp: () => 'a', ...overrides })
    return { calls, ended }
  }

  it('answers a request for a state directory, once the JSON is complete, and closes the connection', async () => {
    const path = socket()
    const { calls, ended } = start(path)
    await untilListening(path)
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":13}\n')
    assert.deepEqual(calls, [{ stateDir, input: '{"op":"view"}' }])
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    assert.equal(await ended, 'stopped')
    assert.equal(existsSync(path), false)
  })

  it('makes the socket private to its user, even when the process umask would leave it open, and puts the umask back', async () => {
    const path = socket()
    const before = process.umask(0)
    process.umask(before)
    process.umask(0)
    let listening = (): void => undefined
    const isListening = new Promise<void>((resolve) => (listening = resolve))
    const { ended } = start(path, { onListening: () => listening() })
    await isListening
    try {
      assert.equal(statSync(path).mode & 0o777, 0o600)
      // The server put the process's umask back when the socket existed, so the caller's own files are made as they always were.
      assert.equal(process.umask(0), 0)
    } finally {
      process.umask(before)
    }
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    await ended
  })

  it('takes a request that arrives in pieces, and one the client ends before it is whole', async () => {
    const path = socket()
    const { calls, ended } = start(path)
    await untilListening(path)
    const pieces = new Promise<string>((resolve) => {
      const client = connect(path)
      let received = ''
      client.setEncoding('utf8')
      client.on('data', (chunk: string) => (received += chunk))
      client.on('close', () => resolve(received))
      client.on('connect', () => {
        client.write(`${stateDir}\n{"op":`)
        setTimeout(() => client.write('"view"}'), 50)
      })
    })
    assert.equal(await pieces, '{"result":13}\n')
    await new Promise<void>((resolve) => {
      const client = connect(path)
      client.on('close', () => resolve())
      client.on('data', () => undefined)
      client.on('connect', () => client.end(`${stateDir}\n{"op":`))
    })
    assert.equal(calls.at(-1)?.input, '{"op":')
    await ask(path, '!shutdown\n')
    await ended
  })

  it('answers 503 for a state directory that is not one (relative, or with no configuration), and when the answer fails', async () => {
    const path = socket()
    const { ended } = start(path, { answer: () => { throw new Error('boom') } })
    await untilListening(path)
    assert.match(await ask(path, 'relative/dir\n{"op":"view"}'), /^\{"error":\{"status":503,"message":"scrum-harness is not configured"\}\}\n$/)
    assert.match(await ask(path, `${dir}\n{"op":"view"}`), /not configured/)
    assert.match(await ask(path, `${stateDir}\n{"op":"view"}`), /^\{"error":\{"status":503,"message":"the runtime cannot act now: boom"\}\}\n$/)
    await ask(path, '!shutdown\n')
    await ended
  })

  it('ends without an answer when the source changed, so the caller answers by itself', async () => {
    const path = socket()
    let stamp = 'a'
    const { ended } = start(path, { sourceStamp: () => stamp })
    await untilListening(path)
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":13}\n')
    stamp = 'b'
    await wait(1100)
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '')
    assert.equal(await ended, 'source')
    assert.equal(existsSync(path), false)
  })

  it('ends when it has been idle, and when it has run its time', async () => {
    const idle = socket()
    assert.equal(await start(idle, { idleMs: 100 }).ended, 'idle')
    const old = socket()
    assert.equal(await start(old, { maxAgeMs: 100 }).ended, 'age')
  })

  it('leaves a server that already answers alone, and takes the place of a socket nobody listens on', async () => {
    const path = socket()
    const first = start(path)
    await untilListening(path)
    assert.equal(await start(path).ended, 'already')
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":13}\n')
    await ask(path, '!shutdown\n')
    await first.ended
    writeFileSync(path, '')
    const second = start(path)
    await untilListening(path)
    await wait(50)
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":13}\n')
    await ask(path, '!shutdown\n')
    await second.ended
  })

  it('is one server for a socket: a second process leaves the first, and its socket, alone', async () => {
    const path = socket()
    const first = start(path)
    await untilListening(path)
    assert.equal(readFileSync(lockPathOf(path), 'utf8'), String(process.pid))
    // the lock, not a probe of the socket, says that a server is there: a busy server refuses a connection when its queue is full
    const second = spawnSync('node', ['--no-warnings', CLI, 'runtime-serve'], { env: { ...process.env, SCRUM_RUNTIME_SOCKET: path }, encoding: 'utf8' })
    assert.match(second.stderr, /ended: already/)
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":13}\n')
    assert.equal(readFileSync(lockPathOf(path), 'utf8'), String(process.pid))
    await ask(path, '!shutdown\n')
    assert.equal(await first.ended, 'stopped')
    assert.equal(existsSync(lockPathOf(path)), false)
  })

  it('takes over from a server that is gone: its lock names a process that does not run, and its socket file is left', async () => {
    const path = socket()
    writeFileSync(lockPathOf(path), '2147483646')
    writeFileSync(path, '')
    const server = start(path)
    await untilListening(path)
    await wait(100)
    assert.equal(readFileSync(lockPathOf(path), 'utf8'), String(process.pid))
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":13}\n')
    await ask(path, '!shutdown\n')
    await server.ended
  })

  it('knows when the source changed by the newest modification time of its files', () => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-rt-src-'))
    mkdirSync(join(root, 'sub'))
    writeFileSync(join(root, 'sub', 'a.ts'), '')
    writeFileSync(join(root, 'notes.txt'), '')
    const before = newestMtime(root)
    utimesSync(join(root, 'notes.txt'), new Date(), new Date(Date.now() + 5000))
    assert.equal(newestMtime(root), before)
    utimesSync(join(root, 'sub', 'a.ts'), new Date(), new Date(Date.now() + 5000))
    assert.notEqual(newestMtime(root), before)
  })
})

describe('scrum runtime through bin/scrum', () => {
  const hasNc = spawnSync('sh', ['-c', 'command -v nc'], { encoding: 'utf8' }).status === 0
  const dir = mkdtempSync(join(tmpdir(), 'scrum-rt-bin-'))
  const state = join(dir, 'state')
  writeMetricsState(state, { repo: 'acme/app', pullRequests: [{ number: 12, by: 'SWE1' }] })
  const sock = join(dir, 'r.sock')
  const env = { ...process.env, SCRUM_STATE_DIR: state, SCRUM_RUNTIME_SOCKET: sock, SCRUM_NAME: '', CODEX_HOME: '', CLAUDE_CONFIG_DIR: '', SCRUM_SESSIONS_DIR: '' }
  const call = (request: object, extra: Record<string, string> = {}) =>
    spawnSync(BIN, ['runtime'], { input: JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), env: { ...env, ...extra }, encoding: 'utf8' })
  const metrics = { op: 'participantMetrics', days: 3, utcOffsetMinutes: 0 }

  after(() => {
    spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env, encoding: 'utf8' })
  })

  it('answers by itself when there is no server, and starts one for the next call', { skip: !hasNc }, async () => {
    const first = call(metrics)
    assert.equal(first.status, 0, first.stderr)
    const direct = JSON.parse(first.stdout) as { result: { participants: unknown[] } }
    assert.equal(direct.result.participants.length, 2)
    await untilListening(sock)
    await wait(300)
  })

  it('then answers through the server, with the same answer, and the exit code of an error', { skip: !hasNc }, () => {
    const direct = call(metrics, { SCRUM_RUNTIME_DIRECT: '1' })
    const served = call(metrics)
    assert.equal(served.status, 0, served.stderr)
    assert.equal(JSON.parse(served.stdout).result.participants.length, JSON.parse(direct.stdout).result.participants.length)
    const bad = call({ op: 'participantMetrics', days: 0 })
    assert.deepEqual([bad.status, JSON.parse(bad.stdout).error.status], [1, 400])
  })

  it('answers a decision by itself, and a call that sets CODEX_HOME by itself, not through the server', { skip: !hasNc }, () => {
    const decision = call({ op: 'decide', decision: { kind: 'answer', target: 'r-20260101-000000-aaaa', by: 'alice', byParticipant: 'owner', payload: { text: 'x' } } })
    assert.deepEqual([decision.status, JSON.parse(decision.stdout).error.status], [1, 404])
    assert.equal(call(metrics, { CODEX_HOME: dir }).status, 0)
  })

  it('answers for every state directory the calls name, from one server', { skip: !hasNc }, () => {
    const other = join(dir, 'other')
    writeMetricsState(other, { repo: 'acme/other', pullRequests: [{ number: 7, by: 'SWE2' }] })
    const a = JSON.parse(call(metrics).stdout).result.pullRequests
    const b = JSON.parse(call(metrics, { SCRUM_STATE_DIR: other }).stdout).result.pullRequests
    assert.deepEqual([a, b], [[{ repo: 'acme/app', number: 12, by: 'SWE1' }], [{ repo: 'acme/other', number: 7, by: 'SWE2' }]])
  })

  it('starts no server while a live process holds the lock, and starts one when the lock names a process that is gone', { skip: !hasNc }, async () => {
    const other = join(dir, 'locked.sock')
    const locked = { SCRUM_RUNTIME_SOCKET: other }
    writeFileSync(`${other}.lock`, String(process.pid))
    writeFileSync(other, '')
    assert.equal(call(metrics, locked).status, 0)
    await wait(1500)
    assert.equal(existsSync(`${other}.started`), false)
    writeFileSync(`${other}.lock`, '2147483646')
    assert.equal(call(metrics, locked).status, 0)
    await untilListening(other)
    spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env: { ...env, ...locked }, encoding: 'utf8' })
  })

  /** A `node` that counts the runs that answer a call by themselves, and can make the server slow to start or fail to start. */
  const shimmed = (name: string, extra: Record<string, string>) => {
    const shimDir = join(dir, `${name}-bin`)
    mkdirSync(shimDir, { recursive: true })
    const log = join(dir, `${name}.log`)
    writeFileSync(
      join(shimDir, 'node'),
      `#!/bin/sh\ncase " $* " in\n  *" runtime-serve "*) sleep "\${SHIM_SERVE_DELAY:-0}"; [ -n "\${SHIM_SERVE_FAIL:-}" ] && exit 1; exec "$SHIM_NODE" "$@" ;;\n  *" runtime "*) echo direct >>"$SHIM_LOG"; exec "$SHIM_NODE" "$@" ;;\n  *) exec "$SHIM_NODE" "$@" ;;\nesac\n`,
      { mode: 0o755 },
    )
    const own = join(dir, `${name}.sock`)
    return { log, own, env: { SCRUM_RUNTIME_SOCKET: own, SHIM_NODE: process.execPath, SHIM_LOG: log, PATH: `${shimDir}:${process.env.PATH ?? ''}`, ...extra } }
  }
  const asyncCall = (extra: Record<string, string>) =>
    new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn(BIN, ['runtime'], { env: { ...env, ...extra }, stdio: ['pipe', 'pipe', 'ignore'] })
      let stdout = ''
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.on('close', (status) => resolve({ status, stdout }))
      child.stdin.end(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...metrics }))
    })

  it('answers a burst of calls that arrive while the server starts through that server, and loads the harness in none of them', { skip: !hasNc }, async () => {
    const slow = shimmed('burst', { SHIM_SERVE_DELAY: '1' })
    const answers = await Promise.all([1, 2, 3, 4].map(() => asyncCall(slow.env)))
    assert.deepEqual(answers.map((one) => one.status), [0, 0, 0, 0])
    assert.deepEqual(answers.map((one) => JSON.parse(one.stdout).result.participants.length), [2, 2, 2, 2])
    assert.equal(existsSync(slow.log) ? readFileSync(slow.log, 'utf8') : '', '')
    spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env: { ...env, ...slow.env }, encoding: 'utf8' })
  })

  it('answers by itself, after a bounded wait, when the server it waits for does not come up', { skip: !hasNc }, async () => {
    const dead = shimmed('dead', { SHIM_SERVE_FAIL: '1' })
    const started = Date.now()
    const answer = await asyncCall(dead.env)
    assert.equal(answer.status, 0)
    assert.equal(JSON.parse(answer.stdout).result.participants.length, 2)
    assert.equal(readFileSync(dead.log, 'utf8'), 'direct\n')
    assert.ok(Date.now() - started < 12_000, `waited ${Date.now() - started} ms`)
  })

  it('does not wait for a server whose start was a long time ago: it answers by itself at once', { skip: !hasNc }, async () => {
    const stale = shimmed('stale', {})
    writeFileSync(`${stale.own}.started`, `${Math.floor(Date.now() / 1000) - 30}\n`)
    const started = Date.now()
    const answer = await asyncCall(stale.env)
    assert.equal(answer.status, 0)
    assert.equal(readFileSync(stale.log, 'utf8'), 'direct\n')
    assert.ok(Date.now() - started < 3_000, `waited ${Date.now() - started} ms`)
  })

  it('is stopped by runtime-stop, which removes the socket', { skip: !hasNc }, async () => {
    const stop = spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env, encoding: 'utf8' })
    assert.equal(stop.status, 0)
    for (let tries = 0; tries < 40 && existsSync(sock); tries += 1) await wait(50)
    assert.equal(existsSync(sock), false)
    assert.match(readFileSync(`${sock}.stop`, 'utf8'), /^\d{13}\n$/, 'the command left the time of the stop')
  })
})

describe('a server whose source changes', () => {
  const quick = (path: string, stamp: () => string, extra: Partial<RuntimeServerOptions> = {}): RuntimeServerOptions => ({ socketPath: path, answer: () => '{}\n', sourceStamp: stamp, sourcePollMs: 20, idleMs: 8_000, maxAgeMs: 20_000, ...extra })

  it('ends when the source changes, with no call to tell it, so that its successor can compile at the update', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'scrum-rt-poll-')), 's.sock')
    let stamp = 'a'
    const ended = serveRuntime(quick(path, () => stamp))
    await untilListening(path)
    stamp = 'b'
    const reason = await Promise.race([ended, wait(3_000).then(() => 'still running')])
    assert.equal(reason, 'source')
    assert.equal(existsSync(path), false)
    assert.equal(existsSync(lockPathOf(path)), false)
  })

  it('does not end while the source stays as it was', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'scrum-rt-stay-')), 's.sock')
    const ended = serveRuntime(quick(path, () => 'same'))
    await untilListening(path)
    await wait(300)
    assert.equal(await Promise.race([ended, wait(10).then(() => 'running')]), 'running')
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    assert.equal(await ended, 'stopped')
  })
})

describe('a server that ends starts the server of the new source only when its source changed', () => {
  const options = (path: string, stamp: () => string): RuntimeServerOptions => ({ socketPath: path, answer: () => '{}\n', sourceStamp: stamp, sourcePollMs: 20, idleMs: 8_000, maxAgeMs: 20_000 })

  it('starts it after a change of the source, and ends all the same when it could not be started', async () => {
    for (const started of [true, false]) {
      const path = join(mkdtempSync(join(tmpdir(), 'scrum-rt-then-')), 's.sock')
      const calls: string[][] = []
      let stamp = 'a'
      const ended = serveThenSucceed(options(path, () => stamp), '/x/src/cli.ts', (socket, cli) => (calls.push([socket, cli]), started))
      await untilListening(path)
      stamp = 'b'
      assert.equal(await Promise.race([ended, wait(3_000).then(() => 'still running')]), 'source')
      assert.deepEqual(calls, [[path, '/x/src/cli.ts']])
      assert.equal(existsSync(lockPathOf(path)), false)
    }
  })

  it('starts none when it was asked to stop', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'scrum-rt-then-stop-')), 's.sock')
    const calls: string[][] = []
    const ended = serveThenSucceed(options(path, () => 'same'), '/x/src/cli.ts', (socket, cli) => (calls.push([socket, cli]), true))
    await untilListening(path)
    await ask(path, '!shutdown\n')
    assert.equal(await ended, 'stopped')
    assert.deepEqual(calls, [])
  })
})

describe('the server of the new source', () => {
  type Spawned = { readonly command: string; readonly args: readonly string[]; readonly options: { readonly detached?: boolean; readonly stdio?: unknown } }
  const fakeSpawn = (log: Spawned[], fail: 'none' | 'throws' = 'none') =>
    ((command: string, args: readonly string[], options: Spawned['options']) => {
      if (fail === 'throws') throw new Error('spawn refused')
      log.push({ command, args, options })
      return { pid: 4242, on: () => undefined, unref: () => void (unrefs.count += 1) }
    }) as unknown as typeof import('node:child_process').spawn
  const unrefs = { count: 0 }

  it('is started by the old one in a process of its own, and marked as started so that a call does not start another', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-rt-succ-'))
    const sock = join(dir, 's.sock')
    const log: Spawned[] = []
    assert.equal(startSuccessor(sock, '/x/src/cli.ts', fakeSpawn(log), () => 1_700_000_000), true)
    assert.deepEqual(log.map((one) => [one.command, one.args, one.options.detached, one.options.stdio]), [[process.execPath, ['--no-warnings', '/x/src/cli.ts', 'runtime-serve'], true, 'ignore']])
    assert.equal(readFileSync(`${sock}.started`, 'utf8'), '1700000000\n')
  })

  it('lets go of the process, so that the old server ends while the new one runs on', () => {
    unrefs.count = 0
    assert.equal(startSuccessor(join(mkdtempSync(join(tmpdir(), 'scrum-rt-unref-')), 's.sock'), '/x/src/cli.ts', fakeSpawn([])), true)
    assert.equal(unrefs.count, 1)
  })

  it('counts a process that could not be started (no program, no process left: node does not throw, it gives a child with no pid) as not started, and marks nothing', () => {
    const sock = join(mkdtempSync(join(tmpdir(), 'scrum-rt-nopid-')), 's.sock')
    const missing = ((_command: string, args: readonly string[], options: object) => spawn('/nonexistent/scrum-test-program', args, options)) as unknown as typeof spawn
    assert.equal(startSuccessor(sock, '/x/src/cli.ts', missing), false)
    assert.equal(existsSync(`${sock}.started`), false)
  })

  it('may fail to start: nothing is marked, and the calls answer by themselves and start a server as when there was none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-rt-succ-fail-'))
    const sock = join(dir, 's.sock')
    assert.equal(startSuccessor(sock, '/x/src/cli.ts', fakeSpawn([], 'throws')), false)
    assert.equal(existsSync(`${sock}.started`), false)
  })
})

const hasNcAtTop = spawnSync('sh', ['-c', 'command -v nc'], { encoding: 'utf8' }).status === 0

describe('a runtime server and its socket directory', () => {
  const directory = (mode: number): string => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-rt-dir-'))
    chmodSync(dir, mode)
    return dir
  }
  const options = (path: string): RuntimeServerOptions => ({ socketPath: path, answer: () => '{}\n', sourceStamp: () => 'a', idleMs: 4_000, maxAgeMs: 10_000 })

  it('refuses a directory that its group or others can write, and creates no socket, lock or mark there', async () => {
    for (const mode of [0o777, 0o775, 0o757]) {
      const dir = directory(mode)
      const path = join(dir, 's.sock')
      assert.equal(await serveRuntime(options(path)), 'unsafe', mode.toString(8))
      assert.deepEqual([existsSync(path), existsSync(`${path}.lock`), existsSync(`${path}.started`)], [false, false, false])
    }
  })

  it('refuses a directory that is a link, and serves in a private one', async () => {
    const real = directory(0o700)
    const link = join(mkdtempSync(join(tmpdir(), 'scrum-rt-link-')), 'l')
    symlinkSync(real, link)
    assert.equal(await serveRuntime(options(join(link, 's.sock'))), 'unsafe')
    const path = join(real, 's.sock')
    const ended = serveRuntime(options(path))
    await untilListening(path)
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    assert.equal(await ended, 'stopped')
  })

  for (const mode of [0o777, 0o775, 0o757]) it(`is not used by a call when the directory of its socket is ${mode.toString(8)}: the call answers by itself and never connects`, { skip: !hasNcAtTop }, async () => {
    const dir = directory(mode)
    const path = join(dir, 's.sock')
    let connections = 0
    const decoy = createServer((client) => {
      connections += 1
      client.end('{"result":{"planted":true}}\n')
    })
    await new Promise<void>((resolve) => decoy.listen(path, resolve))
    const state = join(dir, 'state')
    writeMetricsState(state, { repo: 'acme/app', pullRequests: [{ number: 12, by: 'SWE1' }] })
    const env = { ...process.env, SCRUM_STATE_DIR: state, SCRUM_RUNTIME_SOCKET: path, SCRUM_NAME: '', CODEX_HOME: '', CLAUDE_CONFIG_DIR: '', SCRUM_SESSIONS_DIR: '' }
    const run = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn(BIN, ['runtime'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
      let stdout = ''
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.on('close', (status) => resolve({ status, stdout }))
      child.stdin.end(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'participantMetrics', days: 3, utcOffsetMinutes: 0 }))
    })
    decoy.close()
    assert.equal(connections, 0)
    assert.equal(run.status, 0)
    assert.equal(JSON.parse(run.stdout).result.planted, undefined)
    assert.equal(existsSync(`${path}.started`), false)
  })

  it('writes the mark over a link that is at its place, not through it', () => {
    const dir = directory(0o700)
    const path = join(dir, 's.sock')
    const target = join(dir, 'victim')
    writeFileSync(target, 'old')
    symlinkSync(target, `${path}.started`)
    const child = { pid: 4242, on: () => undefined, unref: () => undefined }
    assert.equal(startSuccessor(path, '/x/src/cli.ts', (() => child) as unknown as typeof spawn, () => 1_700_000_000), true)
    assert.equal(readFileSync(target, 'utf8'), 'old')
    assert.deepEqual([lstatSync(`${path}.started`).isSymbolicLink(), readFileSync(`${path}.started`, 'utf8')], [false, '1700000000\n'])
  })

  it('takes over a lock that holds a dead process, replacing a link at its place and not writing through it', () => {
    const dir = directory(0o700)
    const lock = join(dir, 's.lock')
    const target = join(dir, 'victim')
    writeFileSync(target, '2147483646')
    symlinkSync(target, lock)
    assert.equal(tryLock(lock), true)
    assert.equal(readFileSync(target, 'utf8'), '2147483646')
    assert.deepEqual([lstatSync(lock).isSymbolicLink(), readFileSync(lock, 'utf8')], [false, String(process.pid)])
  })

  it('refuses a path that is too long for a socket, and makes no directory for it', async () => {
    const base = directory(0o700)
    const deep = join(base, 'd'.repeat(120))
    assert.equal(await serveRuntime(options(join(deep, 's.sock'))), 'unsafe')
    assert.equal(existsSync(deep), false)
  })

  it('refuses a directory of another account, and a path whose directory is a file', async (context) => {
    const dir = directory(0o700)
    const real = process as unknown as { getuid: () => number }
    const other = real.getuid() + 1
    context.mock.method(real, 'getuid', () => other)
    assert.equal(await serveRuntime(options(join(dir, 's.sock'))), 'unsafe')
    context.mock.restoreAll()
    const file = join(dir, 'a-file')
    writeFileSync(file, 'x', { mode: 0o600 })
    assert.equal(await serveRuntime(options(join(file, 's.sock'))), 'unsafe')
  })

  it('leaves no temporary file behind when it cannot put the file in place', () => {
    const dir = directory(0o700)
    mkdirSync(join(dir, 'taken', 'inside'), { recursive: true })
    assert.throws(() => replaceFile(join(dir, 'taken'), 'x'))
    assert.deepEqual(readdirSync(dir), ['taken'])
  })

  it('makes the directory when it is not there, with mode 0700 whatever the umask, and serves in it', async () => {
    const base = directory(0o700)
    const path = join(base, 'a', 'b', 's.sock')
    const previous = process.umask(0o002)
    let ended: Promise<string>
    try {
      ended = serveRuntime(options(path))
      await untilListening(path)
    } finally {
      process.umask(previous)
    }
    assert.deepEqual([join(base, 'a'), join(base, 'a', 'b')].map((made) => lstatSync(made).mode & 0o777), [0o700, 0o700])
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    assert.equal(await ended, 'stopped')
  })

  it('takes over a lock whose link goes nowhere, and one that names a process of another account (EPERM)', (context) => {
    const dir = directory(0o700)
    const dangling = join(dir, 'd.lock')
    symlinkSync(join(dir, 'nowhere'), dangling)
    assert.equal(tryLock(dangling), true)
    const lock = join(dir, 'e.lock')
    writeFileSync(lock, '1')
    context.mock.method(process, 'kill', () => {
      throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
    })
    assert.equal(tryLock(lock), true)
    assert.equal(readFileSync(lock, 'utf8'), String(process.pid))
  })
})

describe('a stop and a server that is still starting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-rt-stop-'))
  const stateDir = join(dir, 'state')
  mkdirSync(stateDir)
  writeFileSync(join(stateDir, 'config.json'), '{}')
  let n = 0
  const socket = (): string => join(dir, `s${(n += 1)}.sock`)
  const options = (path: string, extra: Partial<RuntimeServerOptions> = {}): RuntimeServerOptions => ({ socketPath: path, answer: () => '{"result":1}\n', sourceStamp: () => 'a', sourcePollMs: 60_000, idleMs: 60_000, maxAgeMs: 60_000, ...extra })
  /** Resolves when the server of these options listens. */
  const listening = (path: string, extra: Partial<RuntimeServerOptions> = {}) => {
    let isUp: () => void = () => undefined
    const up = new Promise<void>((resolve) => (isUp = resolve))
    const ended = serveRuntime(options(path, { ...extra, onListening: () => isUp() }))
    return { up, ended }
  }

  it('leaves its mark before it asks, and reports that no server was reached when none listens', async () => {
    const path = socket()
    assert.equal(await requestStop(path, () => 1234), false)
    assert.equal(readFileSync(stopMarkOf(path), 'utf8'), '1234\n')
  })

  it('puts the mark in place with a new file, so that a link at its path is replaced and what it pointed to is left alone', async () => {
    const path = socket()
    const target = join(dir, `target${n}.txt`)
    writeFileSync(target, 'not a mark')
    symlinkSync(target, stopMarkOf(path))
    assert.equal(await requestStop(path, () => 7), false)
    assert.equal(readFileSync(target, 'utf8'), 'not a mark', 'the file the link pointed to is as it was')
    assert.equal(lstatSync(stopMarkOf(path)).isSymbolicLink(), false, 'the link is gone')
    assert.equal(readFileSync(stopMarkOf(path), 'utf8'), '7\n')
  })

  it('writes no mark where a server would not have started, and does not connect: a directory others can write, one that is not the user\'s, a path too long for a socket', async () => {
    const open = mkdtempSync(join(tmpdir(), 'scrum-rt-stop-open-'))
    chmodSync(open, 0o777)
    const inOpen = join(open, 's.sock')
    assert.equal(await requestStop(inOpen, () => 1), false)
    assert.equal(existsSync(stopMarkOf(inOpen)), false, 'a directory others can write gets no mark')
    const missing = join(dir, 'no-such-directory', 's.sock')
    assert.equal(await requestStop(missing, () => 1), false)
    assert.equal(existsSync(join(dir, 'no-such-directory')), false, 'no directory is made for a stop')
    const tooLong = join(dir, `${'x'.repeat(140)}.sock`)
    assert.equal(await requestStop(tooLong, () => 1), false)
    assert.equal(existsSync(stopMarkOf(tooLong)), false, 'a path too long for a socket gets no mark')
  })

  it('does not believe a mark dated more than a minute ahead, so that one stop cannot end every server that starts after it; a little ahead is believed', async () => {
    const path = socket()
    writeFileSync(stopMarkOf(path), `${Date.now() + 120_000}\n`)
    const far = listening(path, { startedAtMs: 0 })
    await Promise.race([far.up, far.ended.then((reason) => assert.fail(`the server ended (${reason}) for a mark two minutes ahead`))])
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    assert.equal(await far.ended, 'stopped')
    writeFileSync(stopMarkOf(path), `${Date.now() + 30_000}\n`)
    assert.equal(await serveRuntime(options(path, { startedAtMs: 0, onListening: () => assert.fail('it listened') })), 'stopped')
  })

  it('ends a server that was still loading when the stop came: it ends as soon as it listens, answers nothing, and leaves no socket or lock', async () => {
    const path = socket()
    await requestStop(path, () => 1_000)
    // This server began at 500 (or exactly at 1000): the stop came while it was loading.
    for (const startedAtMs of [500, 1_000]) {
      let answered = false
      const ended = serveRuntime(options(path, { startedAtMs, onListening: () => (answered = true) }))
      assert.equal(await ended, 'stopped')
      assert.equal(answered, false, 'it never says it listens')
      assert.equal(existsSync(path), false)
      assert.equal(existsSync(lockPathOf(path)), false)
    }
  })

  it('does not touch a server that began after the stop: an old mark says nothing about it', async () => {
    const path = socket()
    await requestStop(path, () => 1_000)
    const { up, ended } = listening(path, { startedAtMs: 1_001 })
    await Promise.race([up, ended.then((reason) => assert.fail(`the server ended (${reason}) instead of listening`))])
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '{"result":1}\n')
    assert.equal(await ask(path, '!shutdown\n'), 'ok\n')
    assert.equal(await ended, 'stopped')
  })

  it('still reaches a server that listens, over the socket, and says so', async () => {
    const path = socket()
    const { up, ended } = listening(path, { startedAtMs: 0 })
    await up
    assert.equal(await requestStop(path, () => 5), true)
    assert.equal(await ended, 'stopped')
    assert.equal(readFileSync(stopMarkOf(path), 'utf8'), '5\n')
  })

  it('stops the successor of an update when the stop comes after the old server began to end for its source, even on a connection it had already accepted', async () => {
    const path = socket()
    let stamp = 'a'
    let successorStarted: () => void = () => undefined
    const isStarted = new Promise<void>((resolve) => (successorStarted = resolve))
    const started: string[] = []
    const { up, ended: old } = (() => {
      let isUp: () => void = () => undefined
      const isListening = new Promise<void>((resolve) => (isUp = resolve))
      const run = serveThenSucceed(options(path, { sourceStamp: () => stamp, onListening: () => isUp() }), '/x/src/cli.ts', (socketPath) => (started.push(socketPath), successorStarted(), true))
      return { up: isListening, ended: run }
    })()
    await up
    // The stop's connection is accepted before the source changes, and writes its request only after the old server has ended for the change.
    const early = connect(path)
    await once(early, 'connect')
    stamp = 'b'
    assert.equal(await ask(path, `${stateDir}\n{"op":"view"}`), '', 'the call is not answered: the server ends for its source')
    await isStarted
    assert.deepEqual(started, [path], 'the successor was started before the stop')
    // The stop: its mark first (nothing listens now), and its request on the connection that was accepted earlier, which the ending server lets go of.
    assert.equal(await requestStop(path, () => 2_000), false)
    const closed = once(early, 'close')
    early.on('data', () => undefined)
    early.end('!shutdown\n')
    await closed
    assert.equal(await old, 'source', 'what the old server was ended for does not change')
    // The successor began at 1500, before the stop at 2000, and ends when it listens.
    const successor = serveRuntime(options(path, { startedAtMs: 1_500, onListening: () => assert.fail('the successor listened') }))
    assert.equal(await successor, 'stopped')
    assert.equal(existsSync(path), false)
  })
})
