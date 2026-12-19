import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { quoted, sshRemote, withoutTputLines } from '../src/adapters/ssh/remote.ts'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { LaunchPlan, TicketRead } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { isHere, parseMachines, placementOf } from '../src/tickets/machines.ts'
import { readTicketSessions } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const MACHINES = {
  desk: { hostname: 'box' },
  rack: { ssh: 'rack-host', command: ['env', 'SCRUM_STATE_DIR=/srv/state', '/srv/scrum/bin/scrum'] },
  bare: { ssh: 'bare-host' },
}

describe('the machines of a team', () => {
  it('takes names with a hostname, an ssh destination and a command, and refuses what could be read as an option or a shell line', () => {
    assert.deepEqual(parseMachines(MACHINES), MACHINES)
    assert.deepEqual(parseMachines({}), {})
    const bad: readonly unknown[] = [
      null, [], 'desk', { '': {} }, { '-x': {} }, { a: null }, { a: { extra: 1 } }, { a: { ssh: '-oProxyCommand=x' } }, { a: { ssh: 'a b' } }, { a: { ssh: '' } }, { a: { hostname: 'a b' } },
      { a: { command: [] } }, { a: { command: 'scrum' } }, { a: { command: [1] } }, { a: { command: ['rel/scrum'] } }, { a: { command: ['/bin/scrum', 'a\nb'] } }, { a: { command: ['-x'] } },
    ]
    for (const one of bad) assert.equal(parseMachines(one), null, JSON.stringify(one))
  })

  it('is read with the ticket section, and a wrong one turns the section off', () => {
    const valid = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker' }
    assert.deepEqual(parseTicket({ ...valid, machines: MACHINES })?.machines, MACHINES)
    assert.equal(parseTicket(valid)?.machines, undefined)
    assert.equal(parseTicket({ ...valid, machines: { a: { ssh: '-x' } } }), null)
    assert.deepEqual(parseTicket({ ...valid, machines: { a: { config: { launch: { tmuxSession: 't' } } } } })?.machines?.a?.config, { launch: { tmuxSession: 't' } })
    for (const bad of [[], 'x', 7, null]) assert.equal(parseTicket({ ...valid, machines: { a: { config: bad } } }), null, JSON.stringify(bad))
  })

  it('names a machine by its listed name or by its hostname, without case, and any other name as a hostname', () => {
    assert.deepEqual(placementOf('DESK', MACHINES), { hostname: 'box', name: 'desk', machine: MACHINES.desk })
    assert.deepEqual(placementOf('Box', MACHINES), { hostname: 'box', name: 'desk', machine: MACHINES.desk })
    assert.deepEqual(placementOf('elsewhere', MACHINES), { hostname: 'elsewhere', name: 'elsewhere' })
    assert.equal(isHere(placementOf('desk', MACHINES), 'BOX'), true)
    assert.equal(isHere(placementOf('rack', MACHINES), 'box'), false)
    assert.equal(isHere(placementOf('rack', MACHINES), 'rack'), true)
  })
})

const dir = mkdtempSync(join(tmpdir(), 'scrum-machines-work-'))
const ticket = { worktrees: join(dir, 'tickets'), repos: { 'example-org/app': join(dir, 'app') }, agent: 'AppWorker', daemonLogins: [], maxSessions: 1, machines: MACHINES }
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir }, Alice: { dir } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
const config = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch }) as Config
const LAUNCHERS = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
const bodyOf = (body: string): TicketRead => ({ title: 'Speed up the list', body, isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' })
const state = () => paths(mkdtempSync(join(tmpdir(), 'scrum-machines-state-')))
const depsOf = (p: ReturnType<typeof state>, extra: Partial<TicketDeps> = {}): TicketDeps => {
  let time = NOW.getTime()
  const signal = (name: string) => ({ sessionId: name, name, state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null })
  return { startFailuresPath: p.startFailures, paths: p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => ['app-1', 'app-2', 'app-42'].map(signal), machine: 'box', ...extra }
}

function world(body: string, remote: { isOk: boolean; output: string } = { isOk: true, output: 'app-42: would start in /srv/tickets/app-42' }) {
  const started: LaunchPlan[] = []
  const calls: { destination: string; command: readonly string[] }[] = []
  const made = new Set<string>()
  const ports = fakePorts({
    launchers: LAUNCHERS,
    members: { windows: () => ['home'], start: (_s: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined },
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => bodyOf(body), pullRequestOf: () => 'none' },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (d) => (made.has(d) ? 'clean' : null) }),
    remote: { run: (destination, command) => { calls.push({ destination, command }); return remote } },
  })
  return { started, calls, ports }
}

describe('a ticket that names another machine', () => {
  it('starts here when the name is a listed name of this machine', () => {
    const w = world('Runs on: desk')
    assert.match(startTicket(config, w.ports, depsOf(state()), 'app#42', false), /^app-42: started/)
    assert.equal(w.calls.length, 0)
  })

  it('is handed to the machine over ssh, with the command the team lists, the ticket, the dry run and a mark that it is handed on', () => {
    const w = world('Runs on: rack')
    const said = startTicket(config, w.ports, depsOf(state()), 'app#42', true)
    assert.deepEqual(w.calls, [{ destination: 'rack-host', command: ['env', 'SCRUM_STATE_DIR=/srv/state', '/srv/scrum/bin/scrum', 'ticket', 'start', 'app#42', '--dry-run', '--no-forward'] }])
    assert.match(said, /^app-42: asked rack over ssh \(rack-host\); it says:\napp-42: would start in \/srv\/tickets\/app-42$/)
    assert.equal(w.started.length, 0, 'nothing is started here')
  })

  it('is refused here, before the other machine is asked, when its author does not run the repository', () => {
    const w = world('Runs on: rack')
    const outsider = { ...w.ports, tickets: { ...w.ports.tickets, read: () => ({ ...bodyOf('Runs on: rack'), authorAssociation: 'NONE' }) } }
    assert.match(startTicket(config, outsider, depsOf(state()), 'app#42', false), /^app-42: not started: app#42 was written by someone who does not run the repository/)
    assert.equal(w.calls.length, 0, 'no trip over ssh to be told the same there')
  })

  it('runs `scrum` when no command is listed, and does not count this machine\'s sessions against the other\'s', () => {
    const w = world('Runs on: bare')
    const p = state()
    startTicket(config, world('').ports, depsOf(p), 'app#1', false)
    startTicket(config, w.ports, depsOf(p), 'app#42', false)
    assert.deepEqual(w.calls[0]?.command, ['scrum', 'ticket', 'start', 'app#42', '--no-forward'])
  })

  it('says why when the machine cannot be reached, and starts nothing here', () => {
    const w = world('Runs on: rack', { isOk: false, output: 'ssh: connect to host rack-host port 22: Connection refused' })
    const said = startTicket(config, w.ports, depsOf(state()), 'app#42', false)
    assert.match(said, /^app-42: not started: app#42 must run on rack, and asking rack-host over ssh failed: ssh: connect to host rack-host port 22: Connection refused$/)
    assert.equal(w.started.length, 0)
  })

  it('is refused, not handed on again, by a machine that was asked and is not the one named', () => {
    const w = world('Runs on: rack')
    assert.match(startTicket(config, w.ports, depsOf(state(), { isForwarded: true }), 'app#42', false), /must run on rack, and this is box: start it there/)
    assert.equal(w.calls.length, 0)
  })

  it('is refused with where to start it when the team gives no way to reach the machine', () => {
    const w = world('Runs on: elsewhere')
    assert.match(startTicket(config, w.ports, depsOf(state()), 'app#42', false), /must run on elsewhere, and this is box: start it there/)
    assert.equal(w.calls.length, 0)
  })
})

describe('the ssh adapter', () => {
  it('quotes each word so that it reaches the other shell as written', () => {
    assert.equal(quoted("it's a $HOME; rm -rf *"), "'it'\\''s a $HOME; rm -rf *'")
  })

  it('runs ssh with no prompt, `--` before the destination, and one quoted line, and says what failed', () => {
    const calls: (readonly string[])[] = []
    const ok = sshRemote((command, args, timeoutMs) => { calls.push([command, ...args, String(timeoutMs)]); return { status: 0, stdout: 'done\n', stderr: 'noise' } })
    assert.deepEqual(ok.run('rack-host', ['/srv/scrum', 'ticket', 'start', 'app#42']), { isOk: true, output: 'done' })
    assert.deepEqual(calls[0], ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', 'rack-host', "'/srv/scrum' 'ticket' 'start' 'app#42'", '120000'])
    const failed = sshRemote(() => ({ status: 255, stdout: '', stderr: 'Permission denied (publickey).\n' }))
    assert.deepEqual(failed.run('rack-host', ['x']), { isOk: false, output: 'Permission denied (publickey).' })
    assert.deepEqual(sshRemote(() => ({ status: null, stdout: '', stderr: 'spawnSync ssh ETIMEDOUT' })).run('h', ['x']).isOk, false)
  })
})

describe('the ssh adapter with an input', () => {
  it('hands what it is given to the program on its standard input', () => {
    const seen: (string | undefined)[] = []
    sshRemote((_command, _args, _timeout, input) => { seen.push(input); return { status: 0, stdout: '', stderr: '' } }).run('h', ['x'], '{"a":1}')
    assert.deepEqual(seen, ['{"a":1}'])
  })
})

describe('the standard error of the other machine', () => {
  const noise = 'tput: No value for $TERM and no -T specified\n'

  it('loses the tput lines a login shell prints at its start, and nothing else', () => {
    assert.equal(withoutTputLines(`${noise}${noise}ls: cannot access 'x'\n`), "ls: cannot access 'x'\n")
    assert.equal(withoutTputLines(`first\n${noise}`), `first\n${noise}`, 'a tput line after the program has spoken is the program\'s')
    assert.equal(withoutTputLines(noise), '')
  })

  it('says only why the program failed', () => {
    const failed = sshRemote(() => ({ status: 1, stdout: '', stderr: `${noise}${noise}/tmp/x has a configuration already\n` }))
    assert.deepEqual(failed.run('h', ['x']), { isOk: false, output: '/tmp/x has a configuration already' })
  })
})

describe('a ticket that starts on a machine with a user for the team', () => {
  const asUser = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { ...launch, ticket: { ...ticket, machines: { ...MACHINES, desk: { hostname: 'box', user: 'team-app' } } } } }) as Config

  it('starts the window as that user, with no account or PATH of the harness\'s own', () => {
    const w = world('')
    assert.match(startTicket(asUser, w.ports, depsOf(state()), 'app#42', false), /^app-42: started/)
    assert.equal(w.started.length, 1)
    assert.equal(w.started[0]?.asUser, 'team-app')
    assert.equal(w.started[0]?.env.PATH, undefined)
    assert.equal(w.started[0]?.env.CLAUDE_CONFIG_DIR, undefined)
  })

  it('records the user in the session, so that the notes of that user are believed only for that session, and records none for a machine that names none', () => {
    const own = state()
    assert.match(startTicket(asUser, world('').ports, depsOf(own), 'app#42', false), /^app-42: started/)
    assert.equal(readTicketSessions(own.ticketSessions).find((one) => one.name === 'app-42')?.user, 'team-app')
    const plain = state()
    assert.match(startTicket(config, world('').ports, depsOf(plain), 'app#42', false), /^app-42: started/)
    assert.equal('user' in (readTicketSessions(plain.ticketSessions).find((one) => one.name === 'app-42') ?? {}), false)
  })

  it('starts it as the harness\'s own user on a machine that names none', () => {
    const w = world('')
    assert.match(startTicket(config, w.ports, depsOf(state()), 'app#42', false), /^app-42: started/)
    assert.equal(w.started[0]?.asUser, undefined)
  })

  it('does not write the trust answers of the harness\'s own login for it, and does not read its own login\'s configuration folder for the session', () => {
    const trusting = parseConfig({ ...base, techlead: 'Lead', members: ['Alice'], launch: { ...launch, members: { ...launch.members, Alice: { dir, configDir: '/lead/.claude-a' } }, ticket: { ...ticket, trustedImports: ['/rules'], machines: { desk: { hostname: 'box', user: 'team-app' } } } } }) as Config
    const approvals: string[] = []
    const w = world('')
    const ports = { ...w.ports, projectTrust: { ...w.ports.projectTrust, outsideImports: () => ['/rules/x.md'], approveImports: (...args: unknown[]) => void approvals.push(String(args[1])) } }
    assert.match(startTicket(trusting, ports, depsOf(state(), { starter: 'Alice' }), 'app#42', false), /^app-42: started/)
    assert.deepEqual(approvals, [])
    assert.equal(w.started[0]?.env.CLAUDE_CONFIG_DIR, undefined)
  })
})
