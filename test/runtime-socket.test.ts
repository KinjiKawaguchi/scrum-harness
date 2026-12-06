import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { posixCksum } from '../src/runtime-socket.ts'
import { longestSocketPath, socketPathProblem } from '../src/runtime-server.ts'
import { writeMetricsState } from './fixtures/metrics-state.ts'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const REPO = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const hasNc = spawnSync('sh', ['-c', 'command -v nc'], { encoding: 'utf8' }).status === 0
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const request = JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'participantMetrics', days: 3, utcOffsetMinutes: 0 })

describe('the directory of the runtime socket', () => {
  const state = (): string => {
    const dir = join(mkdtempSync(join(tmpdir(), 'scrum-rs-')), 'state')
    writeMetricsState(dir, { repo: 'acme/app', pullRequests: [{ number: 12, by: 'SWE1' }] })
    return dir
  }
  const baseEnv = (stateDir: string, extra: Record<string, string>): NodeJS.ProcessEnv => {
    const { SCRUM_RUNTIME_SOCKET: _socket, XDG_RUNTIME_DIR: _xdg, ...rest } = process.env
    return { ...rest, SCRUM_STATE_DIR: stateDir, SCRUM_NAME: '', CODEX_HOME: '', CLAUDE_CONFIG_DIR: '', SCRUM_SESSIONS_DIR: '', ...extra }
  }

  it('is named by the same number in the shell and in the code (the POSIX cksum)', () => {
    for (const text of ['', 'a', '/Users/x/Develop/scrum-harness', `/home/u/${'b'.repeat(300)}`, '/tmp/\u00e9\u3042/z']) {
      const said = spawnSync('sh', ['-c', 'printf %s "$0" | cksum', text], { encoding: 'utf8' }).stdout.split(' ')[0]
      assert.equal(String(posixCksum(text)), said, text)
    }
  })

  it('is made by the harness with mode 0700 under a umask of 002, in a group-writable $XDG_RUNTIME_DIR, and is the one `runtime-stop` finds', { skip: !hasNc }, async () => {
    // A short place: a socket's path is at most 103 bytes on macOS, and its temporary directory is long.
    const xdg = mkdtempSync(join('/tmp', 'rx-'))
    chmodSync(xdg, 0o775)
    const dir = join(xdg, 'scrum-harness', String(posixCksum(REPO)))
    const env = baseEnv(state(), { XDG_RUNTIME_DIR: xdg })
    const first = spawnSync('sh', ['-c', 'umask 002; exec "$0" runtime', BIN], { input: request, env, encoding: 'utf8' })
    assert.equal(first.status, 0, first.stderr)
    for (let tries = 0; tries < 100 && !existsSync(join(dir, '.runtime.sock')); tries += 1) await wait(100)
    assert.equal(existsSync(join(dir, '.runtime.sock')), true, 'the server listens in the directory the code names')
    assert.equal(lstatSync(dir).mode & 0o777, 0o700)
    const stop = spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env, encoding: 'utf8' })
    assert.equal(stop.stdout.includes('no runtime server runs'), false, 'the code looks where the shell put the socket')
    for (let tries = 0; tries < 100 && existsSync(join(dir, '.runtime.sock')); tries += 1) await wait(100)
    assert.equal(existsSync(join(dir, '.runtime.sock')), false)
  })

  it('is under ~/.cache when there is no $XDG_RUNTIME_DIR (the default on macOS), in the place the code names', { skip: !hasNc }, async () => {
    const home = mkdtempSync(join('/tmp', 'rh-'))
    const dir = join(home, '.cache', 'scrum-harness', String(posixCksum(REPO)))
    const env = baseEnv(state(), { HOME: home })
    const first = spawnSync('sh', ['-c', 'umask 002; exec "$0" runtime', BIN], { input: request, env, encoding: 'utf8' })
    assert.equal(first.status, 0, first.stderr)
    for (let tries = 0; tries < 100 && !existsSync(join(dir, '.runtime.sock')); tries += 1) await wait(100)
    assert.equal(existsSync(join(dir, '.runtime.sock')), true, 'the server listens in the directory the code names')
    assert.equal(lstatSync(dir).mode & 0o777, 0o700)
    const stop = spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env, encoding: 'utf8' })
    assert.equal(stop.stdout.includes('no runtime server runs'), false, 'the code looks where the shell put the socket')
    for (let tries = 0; tries < 100 && existsSync(join(dir, '.runtime.sock')); tries += 1) await wait(100)
    assert.equal(existsSync(join(dir, '.runtime.sock')), false)
  })

  it('says in the log of errors, once for each cause, why a call does not use the server, and the call answers by itself', { skip: !hasNc }, () => {
    for (const [mode, why] of [[0o775, 'can be written by its group'], [0o757, 'can be written by others']] as const) {
      const stateDir = state()
      const dir = mkdtempSync(join(tmpdir(), 'scrum-rs-open-'))
      chmodSync(dir, mode)
      const env = baseEnv(stateDir, { SCRUM_RUNTIME_SOCKET: join(dir, 's.sock') })
      for (let call = 0; call < 2; call += 1) {
        const run = spawnSync(BIN, ['runtime'], { input: request, env, encoding: 'utf8' })
        assert.equal(run.status, 0, run.stderr)
        assert.equal(JSON.parse(run.stdout).result.participants.length, 2)
      }
      const lines = readFileSync(join(stateDir, 'log', 'errors.log'), 'utf8').split('\n').filter((line) => line.includes('runtime socket'))
      assert.equal(lines.length, 1, `${mode.toString(8)}: ${lines.join(' | ')}`)
      assert.match(lines[0] ?? '', new RegExp(`${why}; the calls answer by themselves`))
      assert.equal(existsSync(join(dir, 's.sock')), false)
    }
  })

  it('says once in the log of errors that a path is too long for a Unix socket, and makes nothing for it', { skip: !hasNc }, () => {
    const stateDir = state()
    const base = mkdtempSync(join(tmpdir(), 'scrum-rs-long-'))
    const dir = join(base, 'd'.repeat(120))
    const env = baseEnv(stateDir, { SCRUM_RUNTIME_SOCKET: join(dir, 's.sock') })
    for (let call = 0; call < 2; call += 1) {
      const run = spawnSync(BIN, ['runtime'], { input: request, env, encoding: 'utf8' })
      assert.equal(run.status, 0, run.stderr)
      assert.equal(JSON.parse(run.stdout).result.participants.length, 2)
    }
    const lines = readFileSync(join(stateDir, 'log', 'errors.log'), 'utf8').split('\n').filter((line) => line.includes('runtime socket'))
    assert.equal(lines.length, 1, lines.join(' | '))
    assert.match(lines[0] ?? '', /bytes, more than a Unix socket path can be on this system \((103|107)\); the calls answer by themselves/)
    assert.equal(existsSync(dir), false, 'no directory is made for a path that cannot be a socket')
  })

  it('is a path of at most 103 bytes on macOS and 107 on Linux, counted in bytes', () => {
    const limit = longestSocketPath()
    assert.equal(limit, process.platform === 'darwin' ? 103 : 107)
    assert.equal(socketPathProblem(`/${'a'.repeat(limit - 1)}`), null)
    assert.match(socketPathProblem(`/${'a'.repeat(limit)}`) ?? '', /more than a Unix socket path can be/)
    assert.match(socketPathProblem(`/${'\u3042'.repeat(Math.ceil(limit / 3))}`) ?? '', /bytes/)
  })

  it('makes the directories above the socket private too, under a umask of 002, when it makes them (a new home with no ~/.cache)', { skip: !hasNc }, async () => {
    const home = mkdtempSync(join('/tmp', 'rh-'))
    const env = baseEnv(state(), { HOME: home })
    const run = spawnSync('sh', ['-c', 'umask 002; exec "$0" runtime', BIN], { input: request, env, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    const leaf = join(home, '.cache', 'scrum-harness', String(posixCksum(REPO)))
    for (let tries = 0; tries < 100 && !existsSync(join(leaf, '.runtime.sock')); tries += 1) await wait(100)
    for (const made of [join(home, '.cache'), join(home, '.cache', 'scrum-harness'), leaf]) assert.equal(lstatSync(made).mode & 0o022, 0, `${made} can be written by its group or others`)
    assert.equal(lstatSync(leaf).mode & 0o777, 0o700)
    spawnSync('node', ['--no-warnings', CLI, 'runtime-stop'], { env, encoding: 'utf8' })
  })
})

describe('scrum runtime-socket', () => {
  const say = (env: Record<string, string>): { readonly status: number | null; readonly stdout: string } => {
    const { SCRUM_RUNTIME_SOCKET: _socket, XDG_RUNTIME_DIR: _xdg, ...rest } = process.env
    const home = mkdtempSync(join(tmpdir(), 'scrum-rsc-'))
    return spawnSync(process.execPath, ['--no-warnings', CLI, 'runtime-socket'], { env: { ...rest, HOME: home, SCRUM_SHARED_DIR: 'off', ...env }, encoding: 'utf8', timeout: 20_000, input: '' })
  }

  it('says the private directory of this checkout under $XDG_RUNTIME_DIR, the one bin/scrum makes, and makes nothing', () => {
    const xdg = mkdtempSync(join(tmpdir(), 'scrum-rsx-'))
    const run = say({ XDG_RUNTIME_DIR: xdg })
    assert.equal(run.status, 0)
    assert.equal(run.stdout, `${join(xdg, 'scrum-harness', String(posixCksum(REPO)), '.runtime.sock')}\n`)
    assert.equal(existsSync(join(xdg, 'scrum-harness')), false)
  })

  it('says the same place under ~/.cache when there is no $XDG_RUNTIME_DIR, and the value of SCRUM_RUNTIME_SOCKET when that is set', () => {
    const home = mkdtempSync(join(tmpdir(), 'scrum-rsh-'))
    assert.equal(say({ HOME: home }).stdout, `${join(home, '.cache', 'scrum-harness', String(posixCksum(REPO)), '.runtime.sock')}\n`)
    assert.equal(say({ SCRUM_RUNTIME_SOCKET: '/run/user/1/scrum.sock' }).stdout, '/run/user/1/scrum.sock\n')
  })
})
