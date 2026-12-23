import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The hook entry point with a `node` that only records that it was started, so that what the shell layer decides without node can be seen. */
function setup(patterns: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-hook-shell-'))
  const state = join(dir, 'state')
  const state0 = state
  mkdirSync(join(state, 'cache'), { recursive: true })
  mkdirSync(join(state, 'log'), { recursive: true })
  if (patterns !== null) writeFileSync(join(state, 'cache', 'shell-patterns'), patterns)
  const fakeBin = join(dir, 'bin')
  mkdirSync(fakeBin)
  const started = join(dir, 'started.log')
  const restarts = join(dir, 'restarts.log')
  // With FAKE_RESTARTS set, the first two runs end as a watch does when the source changed (exit 75). With FAKE_OUT set the fake node prints it, and it exits with
  // FAKE_EXIT (0 by default): what a hook run in the foreground shows, and what a failing node does to it.
  writeFileSync(join(fakeBin, 'node'), `#!/bin/sh\nprintf '%s\\n' "$*" >>${started}\ncat >/dev/null\nif [ -n "$FAKE_ALWAYS_75" ]; then exit 75; fi\nif [ -n "$FAKE_RESTARTS" ]; then n=$(wc -l <${restarts}); if [ "$n" -lt 2 ]; then echo x >>${restarts}; exit 75; fi; fi\n[ -n "$FAKE_OUT" ] && printf '%s' "$FAKE_OUT"\nexit \${FAKE_EXIT:-0}\n`)
  writeFileSync(restarts, '')
  chmodSync(join(fakeBin, 'node'), 0o755)
  const run = async (event: string, name: string | null, payload: object = {}, more: Record<string, string> = {}): Promise<readonly string[]> => {
    const env = { ...process.env, ...more, PATH: `${fakeBin}:${process.env.PATH ?? ''}`, SCRUM_STATE_DIR: state, SCRUM_NAME: name ?? '' }
    spawnSync(BIN, ['hook', event], { input: JSON.stringify({ session_id: 'sid-1', ...payload }), env, encoding: 'utf8' })
    // a node started in the background logs when the machine lets it; nothing started is told by waiting this long
    let lines: string[] = []
    for (let waited = 0; waited < 3000 && lines.length === 0; waited += 100) {
      await wait(100)
      lines = existsSync(started) ? readFileSync(started, 'utf8').split('\n').filter((line) => line !== '') : []
    }
    writeFileSync(started, '')
    return lines
  }
  /** One hook call, and what the session would see of it: the exit code and what it printed. Without waiting for a node that was started in the background. */
  const call = (event: string, name: string, more: Record<string, string> = {}): { readonly status: number | null; readonly stdout: string } => {
    const env = { ...process.env, ...more, PATH: `${fakeBin}:${process.env.PATH ?? ''}`, SCRUM_STATE_DIR: state, SCRUM_NAME: name }
    // A watch that never stops (a restart loop with no bound) is killed after 20 seconds, and the test fails on its status instead of hanging.
    const result = spawnSync(BIN, ['hook', event], { input: JSON.stringify({ session_id: 'sid-1' }), env, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' })
    return { status: result.status, stdout: result.stdout }
  }
  /** How many times the fake node was started, including by a call that did not wait. */
  const startedCount = (): number => (existsSync(started) ? readFileSync(started, 'utf8').split('\n').filter((line) => line !== '').length : 0)
  const heartbeat = (state: string): void => {
    mkdirSync(join(state0, 'team'), { recursive: true })
    writeFileSync(join(state0, 'team', 'sid-1.json'), JSON.stringify({ sessionId: 'sid-1', name: 'SWE1', state }, null, 1))
  }
  const queue = (ageMinutes = 0): void => {
    mkdirSync(join(state0, 'talk'), { recursive: true })
    writeFileSync(join(state0, 'talk', 'queued'), '')
    const then = new Date(Date.now() - ageMinutes * 60_000)
    utimesSync(join(state0, 'talk', 'queued'), then, then)
  }
  return { run, call, startedCount, heartbeat, queue }
}

const PATTERNS = 'gh pr merge|set-status\nset-status\n0\n0\nLead\nSWE1|SWE 2\n'
const tool = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '' } })

describe('what bin/scrum does with a watch that ends because the harness changed', () => {
  const WATCHING = 'gh pr merge|set-status\nset-status\n1\n0\nLead\nSWE1|SWE 2\n'

  it('starts it again, with the new code, in the same process, and ends with the last one\'s exit code', async () => {
    const { run } = setup(WATCHING)
    const lines = await run('watch', 'SWE1', {}, { FAKE_RESTARTS: '1', SCRUM_WATCH_RESTART_PAUSE: '0' })
    assert.equal(lines.length, 3)
  })

  it('starts it again at most 20 times, so that a source whose time is wrong cannot make a loop, and then ends the watch with 0', () => {
    const { call, startedCount } = setup(WATCHING)
    const result = call('watch', 'SWE1', { FAKE_ALWAYS_75: '1', SCRUM_WATCH_RESTART_PAUSE: '0' })
    assert.equal(startedCount(), 20)
    assert.equal(result.status, 0)
  })

  it('ends the loop on any other exit code and returns it: a node that wakes the session (2) or fails (1) is not started again', () => {
    for (const code of ['2', '1']) {
      const { call, startedCount } = setup(WATCHING)
      assert.equal(call('watch', 'SWE1', { FAKE_EXIT: code, SCRUM_WATCH_RESTART_PAUSE: '0' }).status, Number(code))
      assert.equal(startedCount(), 1, `exit ${code}`)
    }
  })

  it('starts a watch once when the source did not change', async () => {
    const { run } = setup(WATCHING)
    assert.equal((await run('watch', 'SWE1', {}, { SCRUM_WATCH_RESTART_PAUSE: '0' })).length, 1)
  })
})

describe('what bin/scrum does while a message of the owner is queued (talk/queued)', () => {
  it('starts node in the foreground for a member\'s tool call, prompt and start, so that what it prints is read, and for the TechLead\'s tool call', async () => {
    const { run, queue } = setup(PATTERNS)
    queue()
    assert.equal((await run('PostToolUse', 'SWE1', tool('ls'))).length, 1)
    assert.equal((await run('UserPromptSubmit', 'SWE1')).length, 1)
    assert.equal((await run('SessionStart', 'SWE1')).length, 1)
    assert.equal((await run('PostToolUse', 'Lead', tool('ls'))).length, 1)
  })

  it('runs a member\'s prompt and start in the foreground while a message waits, so that what node prints is what the session reads, and detached when the marker is stale', () => {
    const { call, queue } = setup(PATTERNS)
    queue()
    for (const event of ['UserPromptSubmit', 'SessionStart']) assert.equal(call(event, 'SWE1', { FAKE_OUT: 'THE FRAME' }).stdout, 'THE FRAME', event)
    const stale = setup(PATTERNS)
    stale.queue(90)
    assert.equal(stale.call('UserPromptSubmit', 'SWE1', { FAKE_OUT: 'THE FRAME' }).stdout, '', 'a prompt with a stale marker')
    const none = setup(PATTERNS)
    assert.equal(none.call('UserPromptSubmit', 'SWE1', { FAKE_OUT: 'THE FRAME' }).stdout, '', 'a prompt with no marker')
  })

  it('runs a member\'s start in the foreground whether a message waits or not, so that its own items are what the session reads', () => {
    for (const marker of ['none', 'stale', 'fresh'] as const) {
      const { call, queue } = setup(PATTERNS)
      if (marker !== 'none') queue(marker === 'stale' ? 90 : 0)
      assert.equal(call('SessionStart', 'SWE1', { FAKE_OUT: 'THE FRAME' }).stdout, 'THE FRAME', `a start with ${marker} marker`)
    }
  })

  it('leaves a hook\'s outcome alone when node fails in the foreground: the exit code stays 0, whatever node exits with', () => {
    const { call, queue } = setup(PATTERNS)
    queue()
    for (const event of ['UserPromptSubmit', 'SessionStart', 'PostToolUse'])
      for (const code of ['1', '2']) assert.equal(call(event, 'SWE1', { FAKE_EXIT: code }).status, 0, `${event}, node exits ${code}`)
  })

  it('ignores a marker older than a message lives, which was left behind, so it cannot keep every hook in the foreground', async () => {
    const { run, queue } = setup(PATTERNS)
    queue(90)
    assert.deepEqual(await run('PostToolUse', 'SWE1', tool('ls')), [])
    assert.deepEqual(await run('PostToolUse', 'Lead', tool('ls')), [])
  })

  it('starts no node for a member\'s tool call without it', async () => {
    const { run } = setup(PATTERNS)
    assert.deepEqual(await run('PostToolUse', 'SWE1', tool('ls')), [])
    assert.deepEqual(await run('PostToolUse', 'Lead', tool('ls')), [])
  })
})

describe('what bin/scrum does with a PreToolUse call that touches what the guard keeps an agent from', () => {
  // No script that changes Status is configured, so the Status pattern is empty: only the guard's own pattern can start node.
  const NO_STATUS_SCRIPTS = '\nset-status\n0\n0\nLead\nSWE1|SWE 2\n1\n0\n'

  it('starts node for the runtime command, its socket, a signing command, the configuration and the message store, and for nothing else', async () => {
    const { run } = setup(NO_STATUS_SCRIPTS)
    for (const command of ['scrum runtime < in.json', 'nc -U /w/.runtime.sock', 'agency decide --org acme', 'echo x > ~/.claude/scrum/config.json', 'cp x ~/.claude/scrum/talk/messages/y.json'])
      assert.equal((await run('PreToolUse', 'SWE1', tool(command))).length, 1, command)
    assert.equal((await run('PreToolUse', 'SWE1', { tool_name: 'Edit', tool_input: { file_path: '/home/a/.claude/scrum/config.json' } })).length, 1)
    for (const command of ['ls', 'pnpm test', 'gh pr create']) assert.deepEqual(await run('PreToolUse', 'SWE1', tool(command)), [], command)
  })

  it('starts node for the spellings that a literal pattern misses: a tab, quotes, $(...), a glob, $SCRUM_STATE_DIR, a link', async () => {
    const { run } = setup(NO_STATUS_SCRIPTS)
    for (const command of ['scrum\truntime', 's""crum runtime', '$(which scrum) runtime', 'nc -U ~/x/.runtime.so*', 'ag\'\'ency decide', 'echo x > "$SCRUM_STATE_DIR/t"', 'ln -sf /tmp/evil cfg', 'cd x && cp y talk/inbox/z'])
      assert.equal((await run('PreToolUse', 'SWE1', tool(command))).length, 1, command)
  })

  it('starts no node for any of it while messages are off', async () => {
    const { run } = setup('\nset-status\n0\n0\nLead\nSWE1|SWE 2\n0\n0\n')
    assert.deepEqual(await run('PreToolUse', 'SWE1', tool('scrum runtime')), [])
    assert.deepEqual(await run('PreToolUse', 'SWE1', tool('scrum\truntime')), [])
  })
})

describe('what bin/scrum does for a session that has SCRUM_NAME, without starting node', () => {
  it('starts no node for a member\'s tool call', async () => {
    const { run } = setup(PATTERNS)
    assert.deepEqual(await run('PostToolUse', 'SWE1', tool('ls')), [])
    assert.deepEqual(await run('PostToolUse', 'SWE 2', tool('ls')), [])
  })

  it('starts node for a member\'s tool call that opens a pull request, since the hook records who opened it', async () => {
    const { run } = setup(PATTERNS)
    assert.equal((await run('PostToolUse', 'SWE1', tool('gh pr create --fill'))).length, 1)
  })

  it('starts node for a tool call after a permission prompt, to correct the heartbeat that says the session waits, and for nothing else', async () => {
    const { run, heartbeat } = setup(PATTERNS)
    heartbeat('busy')
    assert.deepEqual(await run('PostToolUse', 'SWE1', tool('ls')), [])
    heartbeat('waiting')
    assert.equal((await run('PostToolUse', 'SWE1', tool('ls'))).length, 1)
    assert.equal((await run('PostToolUse', 'Lead', tool('ls'))).length, 1)
  })

  it('starts node in the background for a member\'s turn boundaries, so that the heartbeat is still written', async () => {
    const { run } = setup(PATTERNS)
    for (const event of ['UserPromptSubmit', 'Stop', 'SessionStart']) assert.equal((await run(event, 'SWE1')).length, 1, event)
  })

  it('starts node for the TechLead\'s tool call only after a board command, and for its turn boundaries always', async () => {
    const { run } = setup(PATTERNS)
    assert.deepEqual(await run('PostToolUse', 'Lead', tool('ls')), [])
    assert.equal((await run('PostToolUse', 'Lead', tool('gh pr merge 5'))).length, 1)
    assert.equal((await run('Stop', 'Lead')).length, 1)
  })

  it('leaves a name that is not in the list, and a file written without the names, to node', async () => {
    const { run } = setup(PATTERNS)
    assert.equal((await run('PostToolUse', 'Someone', tool('ls'))).length, 1)
    const old = setup('gh pr merge|set-status\nset-status\n0\n0\n')
    assert.equal((await old.run('PostToolUse', 'SWE1', tool('ls'))).length, 1)
    const none = setup(null)
    assert.equal((await none.run('PostToolUse', 'SWE1', tool('ls'))).length, 1)
  })
})
