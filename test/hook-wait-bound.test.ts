import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const CALL = JSON.stringify({ session_id: 'sid-1', tool_name: 'Bash', tool_input: { command: 'ls', description: 'x' }, tool_use_id: 't' })
/** A wait inside the script that stands for node: the `sleep` holds none of the call's output, so that only the script itself is what is waited for. */
const SLEEP = (seconds: number): string => `/bin/sleep ${seconds} >/dev/null 2>&1 </dev/null`
type Shims = { readonly clock?: boolean; readonly slowSleep?: boolean }

/** bin/scrum with a `node` that is a script of the test: it reads what it is given, then answers as `body` says. No file of patterns is there, so every PreToolUse call is asked of node. */
function entry(body: string, shims: Shims = {}) {
  const home = mkdtempSync(join(tmpdir(), 'scrum-wait-'))
  const state = join(home, '.claude', 'scrum')
  mkdirSync(join(state, 'cache'), { recursive: true })
  mkdirSync(join(home, 'bin'))
  const script = (name: string, text: string): void => {
    writeFileSync(join(home, 'bin', name), `#!/bin/sh\n${text}\n`)
    chmodSync(join(home, 'bin', name), 0o755)
  }
  script('node', `cat >/dev/null\n${body}`)
  // A clock that runs a thousand seconds on each look, and a `sleep` that takes a second and a fifth: a machine whose steps take far longer than they should.
  if (shims.clock === true) script('date', `n=$(cat ${join(home, 'ticks')} 2>/dev/null || echo 0)\necho $((n + 1000)) >${join(home, 'ticks')}\necho $((n + 1000))`)
  if (shims.slowSleep === true) script('sleep', 'exec /bin/sleep 1.2')
  const ask = (env: Record<string, string> = {}) => {
    const started = Date.now()
    const done = spawnSync('/bin/sh', [BIN, 'hook', 'PreToolUse'], { input: CALL, env: { PATH: `${join(home, 'bin')}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, ...env }, encoding: 'utf8', timeout: 30_000 })
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, seconds: (Date.now() - started) / 1000, leftover: readdirSync(join(state, 'cache')) }
  }
  return { ask }
}

const decisionOf = (stdout: string): string => (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision

describe('the answer of node to a PreToolUse call', () => {
  it('is passed on as it is when it comes in time: its output, its error output and its exit code, and nothing is left on disk', () => {
    const quick = entry(`echo '{"answer":"as is"}'\necho 'said on stderr' >&2\nexit 2`).ask()
    assert.equal(quick.stdout, '{"answer":"as is"}\n')
    assert.equal(quick.stderr, 'said on stderr\n')
    assert.equal(quick.status, 2)
    assert.deepEqual(quick.leftover, [])
  })

  it('is waited for longer than a second by default', () => {
    const slow = entry(`${SLEEP(1)}\necho '{"answer":"late but in time"}'`).ask()
    assert.equal(slow.stdout, '{"answer":"late but in time"}\n')
    assert.equal(slow.status, 0)
  })

  it('refuses the call, with the way out, when it has not come within the time, and stops node', () => {
    const marks = mkdtempSync(join(tmpdir(), 'scrum-wait-marks-'))
    const refused = entry(`${SLEEP(3)}\ntouch ${join(marks, 'finished')}\necho '{"answer":"too late"}'`).ask({ SCRUM_PRE_WAIT_SECONDS: '1' })
    const answer = JSON.parse(refused.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }
    assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny')
    assert.equal(answer.hookSpecificOutput.hookEventName, 'PreToolUse')
    assert.match(answer.hookSpecificOutput.permissionDecisionReason, /did not answer.*try the command again/)
    assert.equal(refused.status, 0)
    assert.ok(refused.seconds < 2.9, `answered in ${refused.seconds} seconds`)
    assert.doesNotMatch(refused.stdout, /too late/)
    spawnSync('sleep', ['3'])
    assert.deepEqual(readdirSync(marks), [], 'node was stopped, so it never finished')
  })

  it('refuses the call when node ends with anything but its two answers, and passes on 0 and 2', () => {
    for (const code of [1, 3, 127, 139]) assert.equal(decisionOf(entry(`exit ${code}`).ask().stdout), 'deny', `exit ${code}`)
    for (const code of [0, 2]) assert.equal(entry(`exit ${code}`).ask().status, code)
    assert.equal(entry('exit 1').ask().status, 0)
  })

  it('is counted by the clock before every step, so that steps which take far longer than they should do not stretch the wait', () => {
    const slowSteps = entry(`${SLEEP(30)}\necho '{"answer":"too late"}'`, { slowSleep: true }).ask({ SCRUM_PRE_WAIT_SECONDS: '2' })
    assert.equal(decisionOf(slowSteps.stdout), 'deny')
    assert.ok(slowSteps.seconds < 5, `answered in ${slowSteps.seconds} seconds`)
  })

  it('takes the setting only as a whole number of seconds from 1 to 7, and otherwise waits 7 seconds at most', () => {
    for (const setting of ['7 0', '999999', '0', 'abc', '-3', '']) {
      const refused = entry(`${SLEEP(3)}\necho '{"answer":"too late"}'`, { clock: true }).ask({ SCRUM_PRE_WAIT_SECONDS: setting })
      assert.equal(decisionOf(refused.stdout), 'deny', JSON.stringify(setting))
    }
  })
})
