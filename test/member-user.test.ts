import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import type { Config } from '../src/config.ts'
import { memberCommand, type WatchdogDeps } from '../src/members/command.ts'
import { parseLaunch } from '../src/members/config.ts'
import { planMember } from '../src/members/plan.ts'
import { readMemberUsers } from '../src/members/user-members.ts'
import type { LaunchPlan } from '../src/ports/index.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'scrum-member-user-'))
const brief = join(dir, 'brief.txt')
writeFileSync(brief, 'You are on the team.\n')
const launchWith = (entry: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  parseLaunch({ tmuxSession: 'team', ...extra, members: { SWE1: { dir, brief, ...entry }, SWE2: { dir, brief } } })
const configWith = (entry: Record<string, unknown> = { user: 'team-app' }, extra: Record<string, unknown> = {}): Config => ({ ...base, techlead: 'TechLead', members: ['SWE1', 'SWE2'], launch: launchWith(entry, extra) })

describe('launch.members.<name>.user', () => {
  it('is an account name of the machine, and not root', () => {
    assert.equal(launchWith({ user: 'team-app' })?.members.SWE1?.user, 'team-app')
    for (const bad of ['root', 'Team', 'a b', '', '1abc', 'x'.repeat(33), 7]) assert.equal(launchWith({ user: bad })?.members.SWE1, undefined, JSON.stringify(bad))
    assert.equal(launchWith({})?.members.SWE1?.user, undefined)
  })
})

describe('the plan of a member that runs as a user', () => {
  const ports = fakePorts({ launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
  const plan = (config: Config, name: string, pickedEnv: Record<string, string> = {}) => planMember(config, name, '/srv/app-state', '/usr/bin', ports.launchers, { pickedEnv })

  it('runs as that user, reports through the drop folder, and carries neither the login the node picked nor the harness\'s PATH nor a configuration directory', () => {
    const planned = plan(configWith({ user: 'team-app', configDir: '/home/lead/.claude-two' }), 'SWE1', { CLAUDE_CONFIG_DIR: '/home/lead/.claude-one' })
    if ('problem' in planned) throw new Error(planned.problem)
    assert.equal(planned.plan.asUser, 'team-app')
    assert.deepEqual(planned.plan.env, { SCRUM_STATE_DIR: '/srv/app-state', SCRUM_NAME: 'SWE1', SCRUM_DROP_DIR: '/srv/app-state/drop' })
  })

  it('is a plan with the harness user\'s environment for a member with no user, and no other member is changed', () => {
    const planned = plan(configWith({ user: 'team-app' }), 'SWE2', { CLAUDE_CONFIG_DIR: '/home/lead/.claude-one' })
    if ('problem' in planned) throw new Error(planned.problem)
    assert.equal(planned.plan.asUser, undefined)
    assert.deepEqual(planned.plan.env, { SCRUM_STATE_DIR: '/srv/app-state', SCRUM_NAME: 'SWE2', CARGO_TARGET_DIR: '/srv/app-state/cargo-target/SWE2', CARGO_INCREMENTAL: '0', CLAUDE_CONFIG_DIR: '/home/lead/.claude-one', PATH: '/usr/bin' })
  })

  it('is refused with launch.mcp, whose command and key are the harness user\'s', () => {
    const planned = plan(configWith({ user: 'team-app' }, { mcp: { org: 'acme', team: 'app' } }), 'SWE1')
    assert.match('problem' in planned ? planned.problem : '', /SWE1 runs as the user team-app, and launch\.mcp does not reach a session of another user/)
    assert.equal('problem' in plan(configWith({ user: 'team-app' }, { mcp: { org: 'acme', team: 'app' } }), 'SWE2'), false)
  })

  it('is not the user of a ticket session, which a machine names', () => {
    const planned = planMember(configWith(), 'app-1', '/srv/app-state', '/usr/bin', ports.launchers, { ticket: { dir, message: 'go', agent: 'SWE1', member: 'SWE1' } })
    if ('problem' in planned) throw new Error(planned.problem)
    assert.equal(planned.plan.asUser, undefined)
  })
})

describe('scrum member start for a member that runs as a user', () => {
  const started: LaunchPlan[] = []
  let picks = 0
  const ports = () =>
    fakePorts({
      members: { windows: () => ['home'], start: (_session: string, one: LaunchPlan) => void started.push(one), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
      funding: () => (picks += 1, { state: 'ok', env: { CLAUDE_CONFIG_DIR: '/home/lead/.claude-one' }, source: 'one' }),
      launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher },
    })

  it('starts it as that user without asking the node for a login, and says so', () => {
    started.length = 0
    picks = 0
    const text = memberCommand(configWith(), ports(), ['start', 'SWE1'], {})
    assert.match(text, /^SWE1: started in .* as the user team-app$/)
    assert.deepEqual([started.length, started[0]?.asUser, picks], [1, 'team-app', 0])
    memberCommand(configWith(), ports(), ['start', 'SWE2'], {})
    assert.equal(picks, 1, 'a member with no user is still given a login')
  })

  it('says so when the host passes a program\'s terminal writes to the clipboard, for a member of a user and for no other, and changes nothing', () => {
    const open = fakePorts({ members: { windows: () => ['home'], start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined, clipboardAcceptsPrograms: () => true }, launchers: { 'claude-code': claudeCodeLauncher, codex: codexLauncher } })
    assert.match(memberCommand(configWith(), open, ['start', 'SWE1'], {}), /\nSWE1: the tmux server has set-clipboard on, so what the session of the user team-app writes to its terminal reaches the clipboard .*set-clipboard external stops that \(the harness does not change it\)$/)
    assert.doesNotMatch(memberCommand(configWith(), open, ['start', 'SWE2'], {}), /set-clipboard/)
    assert.doesNotMatch(memberCommand(configWith(), ports(), ['start', 'SWE1'], {}), /set-clipboard/)
  })

  it('shows the user with --dry-run', () => {
    assert.match(memberCommand(configWith(), ports(), ['start', 'SWE1'], { 'dry-run': true }), /^SWE1: in .* as the user team-app\n/)
  })

  it('does not resume a conversation, which is in that user\'s home', () => {
    started.length = 0
    assert.match(memberCommand(configWith(), ports(), ['start', 'SWE1'], { resume: true }), /--resume does not apply to a member that runs as the user team-app/)
    assert.equal(started.length, 0)
  })

  it('is recorded as started as that user before the window is made, and the record is taken back when it is started as the harness user, and a dry run writes none', () => {
    const memberUsersPath = join(dir, 'member-users.json')
    const clock = { now: () => NOW, sleep: () => undefined, signals: () => [], startFailuresPath: join(dir, 'failures.json'), memberUsersPath } satisfies WatchdogDeps
    memberCommand(configWith(), ports(), ['start', 'SWE1'], { 'dry-run': true }, clock)
    assert.deepEqual(readMemberUsers(memberUsersPath), [])
    memberCommand(configWith(), ports(), ['start', 'SWE1'], {}, clock)
    assert.deepEqual(readMemberUsers(memberUsersPath), [{ name: 'SWE1', user: 'team-app', at: NOW.toISOString() }])
    memberCommand(configWith({}), ports(), ['start', 'SWE1'], {}, clock)
    assert.deepEqual(readMemberUsers(memberUsersPath), [])
  })

  it('is not watched for a sign of life, which the harness user\'s records do not hold for it', () => {
    started.length = 0
    const clock = { at: NOW.getTime() }
    const deps: WatchdogDeps = { startFailuresPath: join(dir, 'failures.json'), now: () => new Date(clock.at), sleep: (milliseconds: number) => void (clock.at += milliseconds), signals: () => [] }
    const text = memberCommand(configWith({ user: 'team-app', startupSeconds: 10 }), ports(), ['start', 'SWE1'], {}, deps)
    assert.match(text, /^SWE1: started in .* as the user team-app$/)
    assert.equal(started.length, 1, 'started once, not closed and started again')
  })
})

describe('the record of the members started as a user', () => {
  const good = JSON.stringify([{ name: 'SWE1', user: 'team-app', at: NOW.toISOString() }])
  const folder = mkdtempSync(join(tmpdir(), 'scrum-member-users-'))

  it('is read from a plain file of the harness user, and from nothing else: a link, a file with a second name, a file of another owner, a long file and one that is not a list', () => {
    const real = join(folder, 'real.json')
    writeFileSync(real, good)
    assert.equal(readMemberUsers(real).length, 1)
    symlinkSync(real, join(folder, 'link.json'))
    assert.deepEqual(readMemberUsers(join(folder, 'link.json')), [], 'a link')
    writeFileSync(join(folder, 'twice.json'), good)
    linkSync(join(folder, 'twice.json'), join(folder, 'second-name.json'))
    assert.deepEqual(readMemberUsers(join(folder, 'twice.json')), [], 'a second name')
    assert.deepEqual(readMemberUsers(real, (process.getuid?.() ?? 0) + 1), [], 'a file of another owner')
    writeFileSync(join(folder, 'long.json'), JSON.stringify([{ name: 'x'.repeat(70_000), user: 'u', at: 'now' }]))
    assert.deepEqual(readMemberUsers(join(folder, 'long.json')), [], 'a long file')
    writeFileSync(join(folder, 'object.json'), '{"name":"SWE1"}')
    assert.deepEqual(readMemberUsers(join(folder, 'object.json')), [])
    assert.deepEqual(readMemberUsers(join(folder, 'missing.json')), [])
  })
})
