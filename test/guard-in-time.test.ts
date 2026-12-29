import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { checkTime, inTime, isOver, MOST_TIME, OutOfTime, startJudging, stopJudging } from '../src/hooks/judging-time.ts'
import { withHooks } from '../src/install.ts'
import { paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

/** The longest that bin/scrum waits for node, in seconds (`run_bounded`). */
const LONGEST_WAIT = 7

const deps = (): HookDeps => ({
  p: paths(mkdtempSync(join(tmpdir(), 'scrum-in-time-'))), config, now: NOW, identity: { sessionId: 'sid-SWE1', name: 'SWE1', pid: null },
  ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
})
const ask = (command: string): string => JSON.stringify(handleHook('PreToolUse', { session_id: 's', tool_name: 'Bash', tool_input: { command } }, deps()).stdout ?? null)

describe('the time of the whole guard', () => {
  const values = Array.from({ length: 110 }, (_, at) => String(at)).join(' ')
  const slow = `parallel 'parallel "parallel echo {} ::: ${values}" ::: ${values}' ::: ${values}`

  it('refuses a line whose words alone take longer to read than the guard has, and says so', () => {
    const started = performance.now()
    const said = ask(slow)
    const took = performance.now() - started
    assert.match(said, /"permissionDecision":"deny"/)
    assert.match(said, /in the time a hook has/)
    assert.ok(took < MOST_TIME + 2000, `${Math.round(took)} ms`)
  })

  it('leaves no deadline behind, and lets an ordinary line through', () => {
    assert.equal(isOver(), false)
    assert.doesNotThrow(() => checkTime())
    assert.equal(ask('parallel echo {} ::: a b'), 'null')
  })

  it('is one for all the steps of a call: a step inside does not start it again, nor end it', () => {
    startJudging(-1)
    try {
      assert.throws(() => inTime(() => checkTime(), () => undefined), OutOfTime)
      assert.equal(isOver(), true)
    } finally {
      stopJudging()
    }
    assert.equal(inTime(() => { throw new OutOfTime() }, () => 'late'), 'late')
    assert.throws(() => inTime(() => { throw new Error('another') }, () => 'late'), /another/)
    assert.equal(isOver(), false)
  })
})

describe('the hook that guards the calls of each tool', () => {
  /** The command that a Codex member is given for `PreToolUse`, and its time-out in seconds. */
  const codex = (scrum: string): { readonly command: string; readonly timeout: number } => {
    const setting = codexLauncher({ name: 'A', spec: {}, brief: '' }, scrum).find((word) => word.startsWith('hooks.PreToolUse=')) ?? ''
    return { command: JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(setting)?.[1] ?? '""') as string, timeout: Number(/timeout=(\d+)/.exec(setting)?.[1]) }
  }
  /** Runs that command with a script of the test in the place of bin/scrum, or with nothing there. */
  const run = (body: string | null) => {
    const scrum = join(mkdtempSync(join(tmpdir(), 'scrum-codex-hook-')), "it's scrum")
    if (body !== null) {
      writeFileSync(scrum, `#!/bin/sh\n${body}\n`)
      chmodSync(scrum, 0o755)
    }
    const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', codex(scrum).command], { input: '{}', encoding: 'utf8', timeout: 20_000 })
    return { status, stdout, stderr }
  }

  it('is given more time than bin/scrum waits for the guard', () => {
    const [claude] = (withHooks({}, '/x/bin/scrum').hooks?.PreToolUse ?? []).flatMap((group) => group.hooks)
    for (const timeout of [claude?.timeout ?? 0, codex('/x/bin/scrum').timeout]) assert.ok(timeout > LONGEST_WAIT, String(timeout))
    assert.ok(MOST_TIME < LONGEST_WAIT * 1000)
    const script = readFileSync(new URL('../bin/scrum', import.meta.url), 'utf8')
    assert.match(script, new RegExp(`limit=\\$\\{SCRUM_PRE_WAIT_SECONDS:-${LONGEST_WAIT}\\}`))
  })

  it('refuses a call of Codex when it is not there, fails, is killed, or ends with 2 and no reason', () => {
    for (const body of [null, 'exit 1', 'kill -9 $$', 'exit 2']) {
      const done = run(body)
      assert.equal(done.status, 2, String(body))
      assert.match(done.stderr, /scrum-harness: the guard did not answer, so the call is refused/, String(body))
    }
  })

  it('passes on what the guard says to Codex, and a reason of its own', () => {
    assert.deepEqual(run(`echo '{"answer":"as is"}'`), { status: 0, stdout: '{"answer":"as is"}\n', stderr: '' })
    const refused = run("echo 'a reason' >&2; exit 2")
    assert.equal(refused.status, 2)
    assert.match(refused.stderr, /^a reason\n/)
  })
})
