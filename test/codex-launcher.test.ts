import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch, readLaunch, type MemberSpec } from '../src/members/config.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import type { Config } from '../src/config.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const SCRUM = '/opt/scrum-harness/bin/scrum'
const argvOf = (spec: MemberSpec, brief = 'Do the work', scrum = SCRUM) => codexLauncher({ name: 'CodexA', spec, brief }, scrum)

/** The `-c` values of an argv, as [key, value] in order. */
const settingsOf = (argv: readonly string[]): readonly (readonly [string, string])[] =>
  argv.flatMap((word, index) => (word === '-c' ? [[(argv[index + 1] ?? '').split('=')[0] ?? '', (argv[index + 1] ?? '').slice((argv[index + 1] ?? '').indexOf('=') + 1)] as const] : []))

describe('the Codex launcher', () => {
  it('starts codex with the brief last, the hooks trusted for the session, and the model and effort given', () => {
    const argv = argvOf({ model: 'gpt-x', effort: 'high' })
    assert.equal(argv[0], 'codex')
    assert.equal(argv.at(-1), 'Do the work')
    assert.deepEqual([argv.includes('--dangerously-bypass-hook-trust'), argv.slice(argv.indexOf('-m'), argv.indexOf('-m') + 2)], [true, ['-m', 'gpt-x']])
    assert.deepEqual(settingsOf(argv).find(([key]) => key === 'model_reasoning_effort'), ['model_reasoning_effort', '"high"'])
  })

  it('passes each hook of the harness by -c, with the same events and limits as a Claude Code member, and no file written', () => {
    const hooks = settingsOf(argvOf({})).filter(([key]) => key.startsWith('hooks.') && key !== 'hooks.state')
    assert.deepEqual(hooks.map(([key]) => key), ['hooks.SessionStart', 'hooks.UserPromptSubmit', 'hooks.PreToolUse', 'hooks.PostToolUse', 'hooks.Stop', 'hooks.SessionEnd'])
    const stop = hooks.find(([key]) => key === 'hooks.Stop')?.[1] ?? ''
    assert.match(stop, /^\[\{hooks=\[\{type="command",command=".*",timeout=15\}\]\}\]$/)
    assert.equal(JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(stop)?.[1] ?? '""'), `${SCRUM} hook Stop`)
  })

  it('stops a call whose PreToolUse hook fails, and leaves the other hooks as they were', () => {
    const blocking = settingsOf(argvOf({})).filter(([key, value]) => key.startsWith('hooks.') && value.includes('onFailure'))
    assert.deepEqual(blocking.map(([key]) => key), ['hooks.PreToolUse'])
    assert.match(blocking[0]?.[1] ?? '', /,timeout=10,onFailure="block"\}\]\}\]$/)
  })

  it('quotes a path with a space or a quote for the shell, and escapes it for TOML', () => {
    const hooks = settingsOf(argvOf({}, 'x', "/opt/my tools/it's/scrum")).filter(([key]) => key === 'hooks.PreToolUse')
    const command = JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(hooks[0]?.[1] ?? '')?.[1] ?? '""') as string
    assert.ok(command.startsWith("'/opt/my tools/it'\\''s/scrum' hook PreToolUse || "), command)
  })

  it('points at the harness\'s own bin/scrum by default', () => {
    const command = JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(settingsOf(codexLauncher({ name: 'A', spec: {}, brief: '' })).find(([key]) => key === 'hooks.Stop')?.[1] ?? '')?.[1] ?? '""') as string
    const path = command.replace(/ hook Stop$/, '')
    assert.equal(existsSync(path), true, path)
  })

  it('leaves approvals and the sandbox to the user\'s Codex configuration, unless told', () => {
    const plain = argvOf({})
    assert.deepEqual([plain.includes('-s'), plain.includes('--dangerously-bypass-approvals-and-sandbox')], [false, false])
    const sandboxed = argvOf({ sandbox: 'read-only' })
    assert.deepEqual(sandboxed.slice(1, 3), ['-s', 'read-only'])
  })

  it('bypasses approvals and the sandbox only for a member that says permissions skip, and then does not also set a sandbox', () => {
    const argv = argvOf({ permissions: 'skip', sandbox: 'read-only' })
    assert.equal(argv[1], '--dangerously-bypass-approvals-and-sandbox')
    assert.equal(argv.includes('-s'), false)
  })

  it('runs the commands of every member without a terminal, so that all their input comes with the call the hook judges', () => {
    const kept = { hidden: ['/keys/a'], readOnly: [] }
    for (const argv of [argvOf({}), argvOf({ permissions: 'skip' }), argvOf({ sandbox: 'workspace-write' }), codexLauncher({ name: 'A', spec: {}, brief: 'x', kept }, SCRUM)]) {
      assert.equal(argv[argv.indexOf('--disable') + 1], 'unified_exec_tty')
      assert.deepEqual([argv.filter((word) => word === '--disable').length, argv.some((word) => word.startsWith('features.'))], [1, false])
    }
    assert.equal(claudeCodeLauncher({ name: 'A', spec: {}, brief: 'x' }).includes('--disable'), false)
  })

  it('has no session name flag (the member is known by SCRUM_NAME), and no brief when there is none', () => {
    assert.equal(argvOf({}).includes('-n'), false)
    assert.equal(argvOf({}, '').at(-1)?.startsWith('hooks.'), true)
  })
})

describe('a Codex member in the launch section', () => {
  it('reads product codex and a sandbox, and leaves out the member whose sandbox is not one, saying which key and what it takes', () => {
    assert.equal(parseLaunch({ tmuxSession: 't', members: { A: { product: 'codex', sandbox: 'workspace-write' } } })?.members.A?.product, 'codex')
    const read = readLaunch({ tmuxSession: 't', members: { A: { sandbox: 'everything' }, B: { product: 'codex' } } })
    assert.deepEqual(Object.keys(read.launch?.members ?? {}), ['B'])
    assert.deepEqual(read.problems, [{ member: 'A', text: 'launch.members.A.sandbox must be one of read-only, workspace-write, danger-full-access (it is "everything")' }])
  })

  it('does not start the member that was left out on the defaults alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-codex-left-out-'))
    const brief = join(dir, 'brief.txt')
    writeFileSync(brief, 'You are CodexA.\n')
    const raw = { tmuxSession: 'team', defaults: { dir, brief, product: 'codex' }, members: { CodexA: { sandbox: 'everything' }, CodexB: {} } }
    const config: Config = { ...base, members: ['CodexA', 'CodexB'], launch: parseLaunch(raw), launchProblems: readLaunch(raw).problems }
    const started: string[] = []
    const ports = fakePorts({ members: { windows: () => ['home'], start: (_s: string, plan: { name: string }) => void started.push(plan.name), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
    const text = memberCommand(config, ports, ['start', 'CodexA', 'CodexB'], {})
    assert.match(text, /CodexA: not started: its launch entry is not valid:\n  - launch\.members\.CodexA\.sandbox must be one of read-only, workspace-write, danger-full-access/)
    assert.match(text, /CodexB: started/)
    assert.deepEqual(started, ['CodexB'])
  })

  it('is started by the launcher of its product, with the same environment as any member', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-codex-member-'))
    const brief = join(dir, 'brief.txt')
    writeFileSync(brief, 'You are CodexA.\n')
    const config: Config = { ...base, members: ['CodexA', 'ClaudeB'], launch: parseLaunch({ tmuxSession: 'team', members: { CodexA: { dir, brief, product: 'codex', model: 'gpt-x' }, ClaudeB: { dir, brief } } }) }
    const ports = fakePorts({ members: { windows: () => ['home'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
    const text = memberCommand(config, ports, ['start', 'CodexA', 'ClaudeB'], { 'dry-run': true })
    assert.match(text, /CodexA: in .*\n  env SCRUM_STATE_DIR=\S+ SCRUM_NAME=CodexA CARGO_TARGET_DIR=\S+ CARGO_INCREMENTAL=0 PATH=<this process's PATH> codex --dangerously-bypass-hook-trust --enable hooks --disable unified_exec_tty -m gpt-x -c 'hooks\.state=.* -c 'hooks\.SessionStart=.*<brief: 15 characters>/)
    assert.match(text, /ClaudeB: in .*\n  env .* claude -n ClaudeB/)
    assert.equal(text.includes('You are CodexA'), false)
  })
})

describe('the Codex launcher with paths to keep a session from', () => {
  const kept = { hidden: ['/keys/a', '/keys/b'], readOnly: ['/state/talk'] }
  const withKept = (spec: MemberSpec) => codexLauncher({ name: 'CodexA', spec, brief: 'Do the work', kept }, SCRUM)

  it('runs the session under a permission profile that hides the one set of paths and makes the other read-only', () => {
    const settings = settingsOf(withKept({}))
    assert.deepEqual(settings.find(([key]) => key === 'default_permissions'), ['default_permissions', '"scrum-ticket"'])
    assert.deepEqual(settings.find(([key]) => key === 'permissions.scrum-ticket'), ['permissions.scrum-ticket', '{extends=":workspace",filesystem={"/keys/a"="none","/keys/b"="none","/state/talk"="read"}}'])
  })

  it('leaves the sandbox to that profile, so it does not also pass one', () => {
    assert.equal(withKept({ sandbox: 'read-only' }).includes('-s'), false)
    assert.deepEqual(argvOf({ sandbox: 'read-only' }).slice(1, 3), ['-s', 'read-only'])
  })

  it('adds nothing when there is nothing to keep it from', () => {
    for (const none of [undefined, { hidden: [], readOnly: [] }]) {
      assert.deepEqual(codexLauncher({ name: 'CodexA', spec: {}, brief: 'x', ...(none === undefined ? {} : { kept: none }) }, SCRUM), argvOf({}, 'x'))
    }
  })
})
