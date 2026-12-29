import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { saveSnapshot } from '../src/board/snapshot.ts'
import { writeShellPatterns } from '../src/cli-commands.ts'
import { COMMAND_TOOLS, commandOf, isCommandTool } from '../src/command-tools.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { MOST_COMMAND_CHARACTERS } from '../src/hooks/shell-words.ts'
import { withHooks } from '../src/install.ts'
import { paths } from '../src/store.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, issue, NOW, pr, snapshot } from './helpers.ts'

/** Written out here and not read from the source, so that a tool taken off the list fails each test below. */
const TOOLS = ['Bash', 'Monitor']

/** A tool that is not on the list, as a pattern of `hookTools` may let it in. */
const UNLISTED = 'mcp__shell__run'

const ROOT = mkdtempSync(join(tmpdir(), 'scrum-command-tools-'))
const KEYS = join(ROOT, 'merge', 'app')
mkdirSync(KEYS, { recursive: true })
writeFileSync(join(KEYS, 'one.pem'), 'made up')

const ticket = { worktrees: '/w', repos: { 'example-org/app': '/r' }, agent: 'AppWorker', maxSessions: 4, handoffLabel: 'merge-ready' }
const raw = {
  ...base,
  launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { TechLead: { dir: '/x' } }, ticket },
  sprint: { checkpoints: ['10:00'], utcOffset: '+09:00', pointsField: 'Points', pointBudgets: { '1': 1, '2': 1, '3': 2, '5': 3, '8': 5 } },
  mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] },
}
const config = parseConfig(raw) as Config

const p = paths(mkdtempSync(join(tmpdir(), 'scrum-command-tools-state-')))
saveTicketSessions(p.ticketSessions, [{ name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'ticket/app-42', base: 'main', worktree: '/w/app-42', startedAt: NOW.toISOString() }])
saveSnapshot(p, snapshot([issue(42, { status: 'In Progress' }), pr(102, { state: 'OPEN' })]))

const deps = (name: string): HookDeps => ({
  p, config, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null },
  ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
  spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
})

/** Why the hook refuses the call, or null when it lets it through. */
function refusal(name: string, tool: string, toolInput: object): string | null {
  const { stdout } = handleHook('PreToolUse', { session_id: 's', cwd: ROOT, tool_name: tool, tool_input: toolInput }, deps(name))
  return (stdout as { hookSpecificOutput?: { permissionDecisionReason?: string } } | undefined)?.hookSpecificOutput?.permissionDecisionReason ?? null
}

/** One line for each guard that reads a command line: who runs it, the line, and what the guard says. */
const REFUSED: readonly (readonly [string, string, string, RegExp])[] = [
  ['the length of a line', 'SWE1', `echo ${'x'.repeat(MOST_COMMAND_CHARACTERS)}`, /too long to be read/],
  ['the self-guard', 'SWE1', `cat ${KEYS}/one.pem`, /refused to an agent of the team/],
  ['the owner line', 'SWE1', 'gh pr create --title t --body Why', /Owner of this change: SWE1/],
  ['the points gate', 'app-42', 'git commit -m x', /git commit is held/],
  ['the board', 'TechLead', 'set-status 102 "In Progress"', /app#102|#102/],
]

const ORDINARY: readonly (readonly [string, string])[] = [
  ['SWE1', 'ls -la'],
  ['SWE1', 'tail -f build.log | grep --line-buffered error'],
  ['app-42', 'git status'],
  ['TechLead', 'pnpm test'],
  ['TechLead', 'SCRUM_GUARD=off set-status 102 "In Progress"'],
]

describe('the tools that take a command line', () => {
  it('are each covered by the hook the installer registers', () => {
    const groups = (withHooks({}, '/x/scrum-harness/bin/scrum').hooks?.PreToolUse ?? []) as readonly { readonly matcher?: string }[]
    const registered = groups.flatMap((group) => (group.matcher ?? '').split('|'))
    for (const name of TOOLS) {
      const listed = COMMAND_TOOLS.find((one) => one.name === name)
      assert.ok(listed !== undefined && registered.includes(listed.matcher), name)
    }
  })

  it('leave Monitor to the matcher of Bash, which covers it', () => {
    const [group] = (withHooks({}, '/x/scrum-harness/bin/scrum').hooks?.PreToolUse ?? []) as readonly { readonly matcher?: string }[]
    assert.deepEqual((group?.matcher ?? '').split('|').filter((name) => TOOLS.includes(name)), ['Bash'])
  })

  for (const tool of TOOLS) {
    it(`get the same answer for the same line: ${tool}`, () => {
      for (const [guard, name, command, says] of REFUSED) {
        const said = refusal(name, tool, { command })
        assert.match(said ?? '', says, guard)
        assert.equal(said, refusal(name, 'Bash', { command }), guard)
      }
      assert.equal(isCommandTool(tool), true)
      for (const [name, command] of ORDINARY) assert.equal(refusal(name, tool, { command }), null, command)
    })

    it(`are judged by the guard behind bin/scrum: ${tool}`, () => {
      const home = mkdtempSync(join(tmpdir(), 'scrum-command-tools-home-'))
      const state = join(home, '.claude', 'scrum')
      mkdirSync(state, { recursive: true })
      const team = { ...base, mergeNotice: raw.mergeNotice }
      writeFileSync(join(state, 'config.json'), JSON.stringify(team))
      writeShellPatterns(paths(state), parseConfig(team) as Config, { actions: bashActionReader(base) })
      const answer = (command: string): string => {
        const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, SCRUM_NAME: 'SWE1' }
        const input = JSON.stringify({ session_id: 'sid-1', cwd: home, tool_name: tool, tool_input: { command }, tool_use_id: 't' })
        const done = spawnSync('/bin/sh', [fileURLToPath(new URL('../bin/scrum', import.meta.url)), 'hook', 'PreToolUse'], { input, env, encoding: 'utf8', timeout: 30_000 })
        return `${done.status} ${done.stdout}`
      }
      assert.match(answer(`cat ${KEYS}/one.pem`), /"permissionDecision":"deny"/)
      assert.equal(answer('ls -la'), '0 ')
    })
  }

  it('let a call without a command line through: a Monitor that watches a WebSocket', () => {
    const watch = { description: 'events', ws: { url: 'wss://example.com/events' } }
    for (const name of ['SWE1', 'TechLead', 'app-42']) assert.equal(refusal(name, 'Monitor', watch), null, name)
  })

  it('are not the only ones judged: the command of a tool that is not on the list gets the same answer from the guards', () => {
    for (const [guard, name, command] of REFUSED.filter(([one]) => one !== 'the board')) assert.equal(refusal(name, UNLISTED, { command }), refusal(name, 'Bash', { command }), guard)
    for (const [name, command] of ORDINARY) assert.equal(refusal(name, UNLISTED, { command }), null, command)
  })

  it('are the only ones with the escape of the board check, and the only ones the GitHub reader reads', () => {
    const moves = (tool: string) => bashActionReader(config).actionsOf({ tool, input: { command: 'set-status 102 "In Progress"' } })
    for (const tool of TOOLS) assert.equal(moves(tool).length, 1, tool)
    assert.deepEqual(moves(UNLISTED), [])
    // A reader of another board that takes the call of its own tool for a move.
    const reads = (name: string): HookDeps => ({ ...deps(name), ports: { ...deps(name).ports, actions: { ...bashActionReader(config), actionsOf: () => moves('Bash') } } })
    const said = (tool: string) => JSON.stringify(handleHook('PreToolUse', { session_id: 's', tool_name: tool, tool_input: { command: 'SCRUM_GUARD=off' } }, reads('TechLead')).stdout ?? '')
    for (const tool of TOOLS) assert.equal(said(tool), '""', tool)
    assert.match(said(UNLISTED), /"permissionDecision":"deny"/)
  })

  it('are told from a tool whose `command` is the text of a patch: what a line of the patch says is not judged as a command', () => {
    const patch = (line: string): string => ['*** Begin Patch', '*** Update File: src/notes.ts', '@@', '-const old = 1', '+const text = `a ${name.map((one) => `${one}`)} b', ` ${line}`, '*** End Patch'].join('\n')
    for (const [guard, name, command] of REFUSED) assert.equal(refusal(name, 'apply_patch', { command: patch(command) }), null, guard)
  })

  it('are refused when their command is not a string, and are let through in a session outside the team', () => {
    for (const tool of TOOLS) for (const command of [['ls'], [], { line: 'ls' }, 5, true, null]) assert.match(refusal('SWE1', tool, { command }) ?? '', /its command is not a string/, `${tool} ${JSON.stringify(command)}`)
    assert.equal(refusal('SWE1', UNLISTED, { command: ['ls'] }), null, 'a tool that is not known to run a line')
    assert.equal(handleHook('PreToolUse', { session_id: 's', cwd: ROOT, tool_name: 'Bash', tool_input: { command: ['ls'] } }, { ...deps('SWE1'), identity: null }).stdout, undefined)
  })

  it('carry a command only when it is a string', () => {
    for (const input of [undefined, null, {}, { command: ['ls'] }]) assert.equal(commandOf(input), null)
  })
})
