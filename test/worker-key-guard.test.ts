import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { fakePorts } from './fake-ports.ts'
import { paths } from '../src/store.ts'
import { deniedToolsOf, keptPathsOf, keyScopeOf } from '../src/tickets/key-scope.ts'
import { config as base } from './helpers.ts'

const HOME = mkdtempSync(join(tmpdir(), 'scrum-keyguard-home-'))
const KEYS = join(HOME, 'keys')
mkdirSync(KEYS, { recursive: true })
writeFileSync(join(KEYS, 'acme-app-AppWorker.key'), 'private')
const config = parseConfig({
  ...base, techlead: 'Lead', members: [],
  launch: { tmuxSession: 't', defaults: {}, members: {}, mcp: { command: '/opt/bin/mcp-wrapper', org: 'acme', team: 'app' }, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'AppWorker', machines: { desk: { keys: { agency: '/opt/agency', dir: KEYS } } } } },
}) as Config
const scope = keyScopeOf(config, HOME)
const p = paths(mkdtempSync(join(tmpdir(), 'scrum-keyguard-')))
const bash = (command: string) => selfGuardReason({ tool_name: 'Bash', tool_input: { command } }, p, { isStoreGuarded: false, keys: scope })
const tool = (name: string, path: string) => selfGuardReason({ tool_name: name, tool_input: { file_path: path } }, p, { isStoreGuarded: false, keys: scope })

describe('what a ticket session is kept from on account of the Workers\' keys', () => {
  it('knows the folders of key files: the usual one and each one a machine names', () => {
    assert.deepEqual(scope.dirs, [join(HOME, '.local/share/agency/agent-keys'), KEYS])
    assert.deepEqual(scope.launchers, ['/opt/bin/mcp-wrapper'])
  })

  it('refuses the agency commands that make, grant or use a key, however they are run', () => {
    for (const command of [
      'agency agent-key new --org acme --team app --as AppWorker',
      '~/.agency/bin/agency agent-key list',
      'agency --dir /d agent-key revoke abc',
      'agency mcp --org acme --team app --as AppWorker',
      'agency mcp --key /x --as Other',
      'env AGENCY_DIR=/d agency agent-key add --key K',
      'sudo agency agent-key list',
      'bash -c "agency agent-key list"',
      'echo ok && agency agent-key list',
      '$(which agency) agent-key list',
    ]) assert.notEqual(bash(command), null, command)
  })

  it('refuses the launch command of the MCP server, and scrum epic-team', () => {
    assert.notEqual(bash('/opt/bin/mcp-wrapper mcp --org acme --team app --as AppWorker'), null)
    assert.notEqual(bash('bin/scrum epic-team key --machine desk'), null)
    assert.notEqual(bash('scrum --foo epic-team remove'), null)
  })

  it('refuses a read of a key file or folder in any form, and a change of it', () => {
    for (const command of [
      `cat ${KEYS}/acme-app-AppWorker.key`,
      `ls ${KEYS}`,
      `head -c 20 ${KEYS}/*`,
      `cp ${KEYS}/acme-app-AppWorker.key /tmp/x`,
      `cat < ${KEYS}/acme-app-AppWorker.key`,
      `cat $HOME/.local/share/agency/agent-keys/x.key`.replace('$HOME', HOME),
      `cat ~/.local/share/agency/agent-keys/x.key`.replace('~', HOME),
      `cd ${KEYS} && cat acme-app-AppWorker.key`,
      `cd ${HOME} && cd keys && cat acme-app-AppWorker.key`,
      `grep -r private ${HOME}`,
      `tar cf /tmp/k.tar ${HOME}`,
      `cat ${HOME}/key*/*.key`,
      `base64 --input=${KEYS}/acme-app-AppWorker.key`,
      `echo $(cat ${KEYS}/acme-app-AppWorker.key)`,
      `rm ${KEYS}/acme-app-AppWorker.key`,
    ]) assert.notEqual(bash(command), null, command)
    for (const name of ['Edit', 'Write', 'MultiEdit']) assert.notEqual(tool(name, join(KEYS, 'x.key')), null, name)
  })

  it('refuses a key file through a link to it', () => {
    const link = join(mkdtempSync(join(tmpdir(), 'scrum-keyguard-link-')), 'k')
    symlinkSync(join(KEYS, 'acme-app-AppWorker.key'), link)
    assert.notEqual(bash(`cat ${link}`), null)
    assert.notEqual(tool('Edit', link), null)
  })

  it('leaves everything else alone, including words that only say the names', () => {
    for (const command of [
      'git commit -m "agency agent-key list is the owner\'s"',
      'echo "agency mcp"',
      'ls ~',
      `ls ${HOME}`,
      'cat README.md',
      'agency --version',
      'agency view --org acme',
      'grep -r agent-key src',
      'scrum ticket start app#1',
      `cat ${HOME}/notes.txt`,
    ]) assert.equal(bash(command), null, command)
    assert.equal(tool('Edit', join(HOME, 'notes.txt')), null)
  })

  it('does nothing without a key scope, so a session that is not a ticket session is not touched', () => {
    assert.equal(selfGuardReason({ tool_name: 'Bash', tool_input: { command: 'agency agent-key list' } }, p, { isStoreGuarded: true, keys: null }), null)
  })
})

describe('the tools a ticket session is started without', () => {
  it('are the key folders and the agency commands for keys, given to claude before the session\'s name', () => {
    const denied = deniedToolsOf(scope)
    assert.ok(denied.includes(`Read(/${KEYS}/**)`))
    assert.ok(denied.includes(`Edit(/${KEYS}/**)`))
    assert.ok(denied.includes('Bash(agency agent-key:*)') && denied.includes('Bash(agency mcp:*)'))
    const argv = claudeCodeLauncher({ name: 'app-1', spec: {}, brief: 'go', denied })
    const at = argv.indexOf('--disallowedTools')
    assert.ok(at !== -1 && at < argv.indexOf('-n'), argv.join(' '))
    assert.equal(argv[argv.indexOf('-n') - 1]?.startsWith('Bash('), true, 'the last rule is followed by an option, not by the brief')
    assert.equal(claudeCodeLauncher({ name: 'a', spec: {}, brief: 'go' }).includes('--disallowedTools'), false)
  })

  it("keep the session's file tools off the harness's message store and its cache, where the definition and the session records are", () => {
    const denied = deniedToolsOf(scope, p.dir)
    assert.ok(denied.includes(`Edit(/${join(p.dir, 'talk')}/**)`), denied.join(' '))
    assert.ok(denied.includes(`Edit(/${join(p.dir, 'cache')}/**)`), denied.join(' '))
    assert.equal(deniedToolsOf(scope).some((rule) => rule.includes(p.dir)), false)
  })
})

describe('the guard in the PreToolUse hook', () => {
  const deps = (name: string | null): HookDeps => ({
    p, config, now: new Date(), identity: name === null ? null : { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
  })
  const decision = (result: ReturnType<typeof handleHook>): string | undefined => (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision
  const call = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })

  it('keeps a ticket session from the keys, without the owner\'s messages being on, and leaves other sessions alone', () => {
    saveTicketSessions(p.ticketSessions, [{ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'ticket/app-1', base: 'main', worktree: '/w/app-1', startedAt: new Date().toISOString() }])
    assert.equal(decision(handleHook('PreToolUse', call('agency agent-key list'), deps('app-1'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', call(`cat ${KEYS}/acme-app-AppWorker.key`), deps('app-1'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', call('ls'), deps('app-1'))), undefined)
    assert.equal(decision(handleHook('PreToolUse', call('agency agent-key list'), deps('app-2'))), undefined, 'a session with no record is not a ticket session')
    assert.equal(decision(handleHook('PreToolUse', call('agency agent-key list'), deps(null))), undefined)
  })

  it("refuses a ticket session a write of its worktree's project hooks, settings and MCP servers, and no other session", () => {
    saveTicketSessions(p.ticketSessions, [{ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'ticket/app-1', base: 'main', worktree: '/w/app-1', startedAt: new Date().toISOString() }])
    assert.equal(decision(handleHook('PreToolUse', call('echo {} > .claude/settings.json'), deps('app-1'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: '/w/app-1/.codex/hooks.json' } }, deps('app-1'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: '/w/app-1/src/a.ts' } }, deps('app-1'))), undefined)
    assert.equal(decision(handleHook('PreToolUse', call('echo {} > .claude/settings.json'), deps('app-2'))), undefined)
  })

  it('refuses a ticket session a write of the harness\'s store, and of its record of the sessions, without the owner\'s messages being on, and no other session', () => {
    saveTicketSessions(p.ticketSessions, [{ name: 'app-1', ticket: { repo: 'app', number: 1 }, branch: 'ticket/app-1', base: 'main', worktree: '/w/app-1', startedAt: new Date().toISOString() }])
    for (const command of [`echo x > ${p.ticketSessions}`, `rm ${p.ticketSessions}`, `cp /tmp/x ${p.ticketSessions}`]) {
      assert.equal(decision(handleHook('PreToolUse', call(command), deps('app-1'))), 'deny', command)
      assert.equal(decision(handleHook('PreToolUse', call(command), deps('app-2'))), undefined, `${command}: a session with no record`)
    }
    assert.equal(decision(handleHook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: p.ticketSessions } }, deps('app-1'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', call(`cat ${p.ticketSessions}`), deps('app-1'))), undefined, 'reading it stays open')
  })

  it('are the same limits as paths for a product whose rules name no tools: the key folders hidden, the store and cache read-only', () => {
    assert.deepEqual(keptPathsOf(scope), { hidden: scope.dirs, readOnly: [] })
    assert.deepEqual(keptPathsOf(scope, p.dir), { hidden: scope.dirs, readOnly: [join(p.dir, 'talk'), join(p.dir, 'cache')] })
  })
})
