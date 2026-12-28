import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const CALL = JSON.stringify({ session_id: 'sid-1', tool_name: 'Bash', tool_input: { command: 'ls', description: 'x' }, tool_use_id: 't' })
/** A wait inside the script that stands for node: the `sleep` holds none of the call's output, so that only the script itself is what is waited for. */
const SLEEP = (seconds: number): string => `/bin/sleep ${seconds} >/dev/null 2>&1 </dev/null`
/** Stand-ins that are slow by so many seconds before they do their work, and a `date` that cannot be had. */
type Shims = { readonly slowDate?: number; readonly slowSleep?: number; readonly noClock?: boolean }

const made: string[] = []
after(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })))
const folder = (prefix: string): string => {
  const path = mkdtempSync(join(tmpdir(), prefix))
  made.push(path)
  return path
}

/** bin/scrum with a `node` that is a script of the test: it reads what it is given, then answers as `body` says. No file of patterns is there, so every PreToolUse call is asked of node. */
function entry(body: string, shims: Shims = {}) {
  const home = folder('scrum-wait-')
  const state = join(home, '.claude', 'scrum')
  mkdirSync(join(state, 'cache'), { recursive: true })
  mkdirSync(join(home, 'bin'))
  const script = (name: string, text: string): void => {
    writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${text}\n`)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  const [started, naps, lengths, watchers] = ['node.pid', 'naps', 'lengths', 'watchers'].map((name) => join(home, name)) as [string, string, string, string]
  script('node', `echo $$ >${started}\ncat >/dev/null\n${body}`)
  // The `sleep` of the script says how long it was asked to sleep, which process it is, and which process asked for it.
  const slowly = (seconds: number | undefined): string => (seconds === undefined ? '' : `/bin/sleep ${seconds}\n`)
  script('sleep', `echo $$ >>${naps}\necho $PPID >>${watchers}\necho "$1" >>${lengths}\n${slowly(shims.slowSleep)}exec /bin/sleep "$1"`)
  if (shims.slowDate !== undefined) script('date', `${slowly(shims.slowDate)}exec /bin/date "$@"`)
  if (shims.noClock === true) script('date', 'exit 1')
  const environment = (env: Record<string, string>) => ({ PATH: `${join(home, 'bin')}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, ...env })
  const ask = (env: Record<string, string> = {}) => {
    const begun = Date.now()
    const done = spawnSync('/bin/sh', [BIN, 'hook', 'PreToolUse'], { input: CALL, env: environment(env), encoding: 'utf8', timeout: 30_000 })
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, seconds: (Date.now() - begun) / 1000, leftover: readdirSync(join(state, 'cache')) }
  }
  /** Starts a call and leaves it running; with `isHeld`, its input is not given yet. */
  const start = (env: Record<string, string> = {}, isHeld = false) => {
    const child = spawn('/bin/sh', [BIN, 'hook', 'PreToolUse'], { env: environment(env), stdio: ['pipe', 'ignore', 'ignore'] })
    if (!isHeld) child.stdin.end(CALL)
    return { child, ended: new Promise<number | null>((done) => child.on('close', (code) => done(code))) }
  }
  const pidsIn = (path: string): readonly number[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((line) => line !== '').map(Number) : [])
  return { ask, start, nodes: () => pidsIn(started), naps: () => pidsIn(naps), lengths: () => pidsIn(lengths), watchers: () => pidsIn(watchers) }
}

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const until = async (is: () => boolean, milliseconds: number): Promise<boolean> => {
  for (const end = Date.now() + milliseconds; Date.now() < end; await pause(50)) if (is()) return true
  return is()
}

const SENTENCE = /^scrum-harness: the guard did not answer\. Wait until (\d\d):(\d\d):(\d\d), then try the command once\.\n$/
/** What a refusal is: the exit code 2 and a sentence on the error output, which stop the call whatever stands on the output. */
const isRefused = (done: { readonly status: number | null; readonly stderr: string }): boolean => done.status === 2 && /did not answer\. Wait .+, then try the command once\./.test(done.stderr)
/** The time a hook has: a refusal that comes later than this stops nothing. */
const HOOK_SECONDS = 10

describe('the answer of node to a PreToolUse call', () => {
  it('is passed on as it is when it comes in time: its output, its error output and its exit code, and nothing is left on disk', () => {
    const quick = entry(`echo '{"answer":"as is"}'\necho 'said on stderr' >&2\nexit 2`).ask()
    assert.equal(quick.stdout, '{"answer":"as is"}\n')
    assert.equal(quick.stderr, 'said on stderr\n')
    assert.equal(quick.status, 2)
    assert.deepEqual(quick.leftover, [])
  })

  it('passes on every one of many quick answers in a row, as node gave it', () => {
    for (const code of [0, 2]) {
      const quick = entry(`echo '{"answer":${code}}'\nexit ${code}`)
      for (let call = 0; call < 40; call += 1) {
        const done = quick.ask()
        assert.deepEqual([done.status, done.stdout], [code, `{"answer":${code}}\n`], `answer ${code}, call ${call}: ${done.stderr}`)
      }
    }
  })

  it('is waited for longer than a second by default', () => {
    const slow = entry(`${SLEEP(1)}\necho '{"answer":"late but in time"}'`).ask()
    assert.equal(slow.stdout, '{"answer":"late but in time"}\n')
    assert.equal(slow.status, 0)
  })

  it('refuses the call when it has not come within the time, and stops node', () => {
    const marks = folder('scrum-wait-marks-')
    const refused = entry(`echo '{"hookSpecificOutput":{"permissionDecision":"allow"}}'\n${SLEEP(3)}\ntouch ${join(marks, 'finished')}`).ask({ SCRUM_PRE_WAIT_SECONDS: '1' })
    assert.ok(isRefused(refused), `${refused.status} ${refused.stderr}`)
    assert.ok(refused.seconds < 2.9, `answered in ${refused.seconds} seconds`)
    spawnSync('/bin/sleep', ['3'])
    assert.deepEqual(readdirSync(marks), [], 'node was stopped, so it never finished')
  })

  it('says in the refusal only until when to wait, and to try once', () => {
    const refused = entry('exit 1').ask()
    const [, hours, minutes, seconds] = SENTENCE.exec(refused.stderr) ?? assert.fail(refused.stderr)
    const now = new Date()
    const ahead = (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) - (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) + 86_400) % 86_400
    assert.ok(ahead > 100 && ahead <= 200, `${ahead} seconds ahead`)
  })

  it('says how long to wait where the time of day cannot be read', () => {
    const refused = entry('exit 1', { noClock: true }).ask()
    assert.equal(refused.status, 2)
    assert.equal(refused.stderr, 'scrum-harness: the guard did not answer. Wait three minutes, then try the command once.\n')
  })

  it('refuses the call when node ends with anything but its two answers, whatever it wrote before, and passes on 0 and 2', () => {
    for (const code of [1, 3, 127, 139]) assert.ok(isRefused(entry(`exit ${code}`).ask()), `exit ${code}`)
    assert.ok(isRefused(entry(`echo '{"hookSpecificOutput":{"permissionDecision":"deny"}}'\nexit 1`).ask()), 'a refusal and then a failure')
    for (const code of [0, 2]) assert.equal(entry(`exit ${code}`).ask().status, code)
  })

  it('is counted from the start of the call, so that a call whose time is over before node is started is refused without it', () => {
    const late = entry('exit 0', { slowDate: 2 })
    assert.ok(isRefused(late.ask({ SCRUM_PRE_WAIT_SECONDS: '2' })))
    assert.deepEqual(late.nodes(), [])
  })

  it('refuses by the end of the limit, and not before the last second of it', () => {
    for (const limit of [2, 3]) {
      const slow = entry(`exec ${SLEEP(30)}`).ask({ SCRUM_PRE_WAIT_SECONDS: String(limit) })
      assert.ok(isRefused(slow))
      assert.ok(slow.seconds > limit - 1 && slow.seconds < limit + 1.5, `limit ${limit}: answered in ${slow.seconds} seconds`)
    }
  })

  it('refuses within the time of a hook when node does not answer, also where a program that the script starts is slow', () => {
    for (const shims of [{}, { slowDate: 3 }, { slowSleep: 2 }]) {
      const slow = entry(`exec ${SLEEP(30)}`, shims).ask()
      assert.ok(isRefused(slow), `${JSON.stringify(shims)}: ${slow.status} ${slow.stderr}`)
      assert.ok(slow.seconds < HOOK_SECONDS, `${JSON.stringify(shims)}: answered in ${slow.seconds} seconds`)
    }
  })

  it('takes the setting only as a whole number within its bounds, and otherwise waits the default at most', () => {
    for (const setting of ['7 0', '999999', '0', 'abc', '-3', '']) {
      const quick = entry(`${SLEEP(1)}`)
      assert.equal(quick.ask({ SCRUM_PRE_WAIT_SECONDS: setting }).status, 0, JSON.stringify(setting))
      const [first] = quick.lengths()
      assert.ok(first !== undefined && first >= 5 && first <= 6.5, `${JSON.stringify(setting)}: ${first}`)
    }
  })

  it('leaves no watcher behind, whether node answers or is stopped', async () => {
    const answered = entry('exit 0')
    const stopped = entry(`exec ${SLEEP(30)}`)
    answered.ask()
    stopped.ask({ SCRUM_PRE_WAIT_SECONDS: '2' })
    const all = () => [...answered.naps(), ...stopped.naps(), ...stopped.nodes()]
    assert.ok(await until(() => all().every((pid) => !isAlive(pid)), 3000), `still running: ${all().filter(isAlive).join(' ')}`)
  })

  it('stops node and the watcher when the waiting side is ended midway, and refuses the call', async () => {
    const midway = entry(`exec ${SLEEP(30)}`)
    const { child, ended } = midway.start()
    assert.ok(await until(() => midway.nodes().length === 1 && midway.naps().length === 1, 5000))
    child.kill('SIGTERM')
    assert.equal(await ended, 2)
    const all = () => [...midway.nodes(), ...midway.naps()]
    assert.ok(await until(() => all().every((pid) => !isAlive(pid)), 3000), `still running: ${all().filter(isAlive).join(' ')}`)
  })

  it('refuses the call, and stops node, when what keeps its time is ended by itself', async () => {
    for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
      const unwatched = entry(`exec ${SLEEP(30)}`)
      const { ended } = unwatched.start()
      assert.ok(await until(() => unwatched.nodes().length === 1 && unwatched.watchers().length === 1, 5000))
      process.kill(unwatched.watchers()[0] as number, signal)
      assert.equal(await ended, 2, signal)
      assert.ok(await until(() => unwatched.nodes().every((pid) => !isAlive(pid)), 3000), signal)
    }
  })

  it('refuses the call, and stops what it started, when the waiting side gets any of the signals that end it', async () => {
    for (const signal of ['SIGHUP', 'SIGINT', 'SIGUSR1', 'SIGUSR2'] as const) {
      const midway = entry(`exec ${SLEEP(30)}`)
      const { child, ended } = midway.start()
      assert.ok(await until(() => midway.nodes().length === 1 && midway.naps().length === 1, 5000))
      child.kill(signal)
      assert.equal(await ended, 2, signal)
      const all = () => [...midway.nodes(), ...midway.naps()]
      assert.ok(await until(() => all().every((pid) => !isAlive(pid)), 3000), `${signal}: still running: ${all().filter(isAlive).join(' ')}`)
    }
  })

  it('refuses a call that is ended before anything is decided', async () => {
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT', 'SIGUSR2'] as const) {
      const early = entry('exit 0')
      const { child, ended } = early.start({}, true)
      await pause(1000)
      child.kill(signal)
      child.stdin.end(CALL)
      assert.equal(await ended, 2, signal)
    }
  })

  it('stops node at the end of the time also where the waiting side is gone', async () => {
    const gone = entry(`exec ${SLEEP(30)}`)
    const { child } = gone.start({ SCRUM_PRE_WAIT_SECONDS: '2' })
    assert.ok(await until(() => gone.nodes().length === 1 && gone.naps().length >= 1, 5000))
    child.kill('SIGKILL')
    const all = () => [...gone.nodes(), ...gone.naps()]
    assert.ok(await until(() => all().every((pid) => !isAlive(pid)), 6000), `still running: ${all().filter(isAlive).join(' ')}`)
  })
})
