import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const CALL = JSON.stringify({ session_id: 'sid-1', tool_name: 'Bash', tool_input: { command: 'ls', description: 'x' }, tool_use_id: 't' })

/** bin/scrum with a `node` that is a script of the test: it reads what it is given, then answers as `body` says. No file of patterns is there, so every PreToolUse call is asked of node. */
function entry(body: string, clock = false, hasPlace = true) {
  const home = mkdtempSync(join(tmpdir(), 'scrum-wait-'))
  const state = join(home, '.claude', 'scrum')
  mkdirSync(join(state, 'cache'), { recursive: true })
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin', 'node'), `#!/bin/sh\ncat >/dev/null\n${body}\n`)
  chmodSync(join(home, 'bin', 'node'), 0o755)
  // A clock that runs a thousand seconds on each look: a machine whose steps take far longer than they should.
  if (clock) {
    writeFileSync(join(home, 'bin', 'date'), `#!/bin/sh\nn=$(cat ${join(home, 'ticks')} 2>/dev/null || echo 0)\necho $((n + 1000)) >${join(home, 'ticks')}\necho $((n + 1000))\n`)
    chmodSync(join(home, 'bin', 'date'), 0o755)
  }
  // With no place to keep what node says: the state directory's cache cannot be written and the temporary folder is not there.
  if (!hasPlace) chmodSync(join(state, 'cache'), 0o500)
  const ask = (env: Record<string, string> = {}) => {
    const started = Date.now()
    const done = spawnSync('/bin/sh', [BIN, 'hook', 'PreToolUse'], { input: CALL, env: { PATH: `${join(home, 'bin')}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, ...(hasPlace ? {} : { TMPDIR: join(home, 'no-such-folder') }), ...env }, encoding: 'utf8', timeout: 30_000 })
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, seconds: (Date.now() - started) / 1000, leftover: readdirSync(join(state, 'cache')).filter((name) => name.startsWith('pre-wait')) }
  }
  return { ask }
}

describe('the answer of node to a PreToolUse call', () => {
  it('is passed on as it is when it comes in time: its output, its error output and its exit code', () => {
    const quick = entry(`echo '{"answer":"as is"}'\necho 'said on stderr' >&2\nexit 2`).ask()
    assert.equal(quick.stdout, '{"answer":"as is"}\n')
    assert.equal(quick.stderr, 'said on stderr\n')
    assert.equal(quick.status, 2)
    assert.deepEqual(quick.leftover, [])
  })

  it('is waited for longer than a second by default', () => {
    const slow = entry(`sleep 1\necho '{"answer":"late but in time"}'`).ask()
    assert.equal(slow.stdout, '{"answer":"late but in time"}\n')
    assert.equal(slow.status, 0)
  })

  it('is bounded in the same way when there is no place to keep what node says: node is stopped, and what it says in time is passed on', () => {
    const marks = mkdtempSync(join(tmpdir(), 'scrum-wait-marks-'))
    const quick = entry(`echo '{"answer":"as is"}'\necho 'said on stderr' >&2\nexit 2`, false, false).ask()
    assert.deepEqual([quick.stdout, quick.stderr, quick.status], ['{"answer":"as is"}\n', 'said on stderr\n', 2])
    const refused = entry(`sleep 2\ntouch ${join(marks, 'finished')}\necho '{"answer":"too late"}'`, false, false).ask({ SCRUM_PRE_WAIT_TENTHS: '3' })
    assert.equal((JSON.parse(refused.stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision, 'deny')
    spawnSync('sleep', ['2.5'])
    assert.deepEqual(readdirSync(marks), [], 'node was stopped, so it never finished')
  })

  it('refuses the call by the clock too, when the steps of the wait take far longer than they should', () => {
    const marks = mkdtempSync(join(tmpdir(), 'scrum-wait-marks-'))
    const slowClock = entry(`sleep 4\ntouch ${join(marks, 'finished')}\necho '{"answer":"too late"}'`, true)
    const refused = slowClock.ask()
    assert.equal((JSON.parse(refused.stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision, 'deny')
    assert.ok(refused.seconds < 3, `answered in ${refused.seconds} seconds`)
  })

  it('refuses the call, with the way out, when it has not come within the time, and stops node', () => {
    const marks = mkdtempSync(join(tmpdir(), 'scrum-wait-marks-'))
    const never = entry(`sleep 2\ntouch ${join(marks, 'finished')}\necho '{"answer":"too late"}'`)
    const refused = never.ask({ SCRUM_PRE_WAIT_TENTHS: '3' })
    const answer = JSON.parse(refused.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }
    assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny')
    assert.equal(answer.hookSpecificOutput.hookEventName, 'PreToolUse')
    assert.match(answer.hookSpecificOutput.permissionDecisionReason, /did not answer in time.*try the command again/)
    assert.equal(refused.status, 0)
    assert.ok(refused.seconds < 3, `answered in ${refused.seconds} seconds`)
    assert.deepEqual(refused.leftover, [])
    assert.doesNotMatch(refused.stdout, /too late/)
    spawnSync('sleep', ['2.5'])
    assert.deepEqual(readdirSync(marks), [], 'node was stopped, so it never finished')
  })
})
