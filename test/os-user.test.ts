import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAsUser } from '../src/adapters/as-user.ts'
import { agencyWorkerKeys } from '../src/adapters/agency/worker-keys.ts'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { tmuxHost } from '../src/adapters/tmux/host.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { runOfLocalUser } from '../src/wiring.ts'
import { planMember } from '../src/members/plan.ts'
import type { LaunchPlan } from '../src/ports/index.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { parseMachines } from '../src/tickets/machines.ts'
import { keyPlanOf } from '../src/tickets/worker-key.ts'
import { world } from './talk-fixture.ts'
import { config as base } from './helpers.ts'

const ok = { status: 0, stdout: '', stderr: '' }
const SUDO = ['sudo', '-n', '-H', '-u', 'team-app', '--']

describe('the user a machine names for a team\'s ticket sessions', () => {
  it('is an account name that is not root, and any other value turns the machines off', () => {
    assert.deepEqual(parseMachines({ box: { user: 'team-app' } }), { box: { user: 'team-app' } })
    for (const bad of ['root', 'Team', '1app', '', 'a b', 'a;b', '-x', 'a'.repeat(33), 7, null, ['a']]) assert.equal(parseMachines({ box: { user: bad } }), null, JSON.stringify(bad))
    const valid = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker' }
    assert.equal(parseTicket({ ...valid, machines: { box: { user: 'team-app' } } })?.machines?.box?.user, 'team-app')
  })

  it('is carried by the key plan of the machine, so the key is made and kept by that user', () => {
    const named = parseConfig({ ...base, techlead: 'Lead', members: [], runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } }, launch: { tmuxSession: 't', defaults: { model: 'm' }, members: { Lead: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker', machines: { box: { user: 'team-app', keys: { agency: '/bin/agency', dir: '/home/team-app/keys' } }, plain: { keys: { agency: '/bin/agency', dir: '/k' } } } } } }) as Config
    assert.deepEqual(keyPlanOf(named, 'box'), { agency: '/bin/agency', file: '/home/team-app/keys/acme@epic-808@AppWorker.key', org: 'acme', team: 'epic-808', worker: 'AppWorker', user: 'team-app' })
    assert.deepEqual(keyPlanOf(named, 'plain'), { agency: '/bin/agency', file: '/k/acme@epic-808@AppWorker.key', org: 'acme', team: 'epic-808', worker: 'AppWorker' })
  })
})

describe('a window that runs as another user', () => {
  const plan: LaunchPlan = { name: 'app-42', dir: '/home/team-app/worktrees/app-42', env: { SCRUM_STATE_DIR: '/srv/app-state', SCRUM_NAME: 'app-42' }, argv: ['claude', '-n', 'app-42', 'the ticket'], asUser: 'team-app' }

  it('runs through sudo without a prompt, in the user\'s home, entering the folder as the user, with the name still on the command line', () => {
    const calls: string[][] = []
    tmuxHost((command, args) => (calls.push([command, ...args]), ok)).start('team', plan)
    assert.deepEqual(calls[0]?.slice(0, 2), ['tmux', 'has-session'])
    const created = calls[1] ?? []
    assert.deepEqual(created.slice(0, 7), ['tmux', 'new-window', '-d', '-t', '=team', '-n', 'app-42'])
    assert.notEqual(created[7], '-c', 'the folder is the user\'s, which the harness\'s own user may not enter')
    assert.deepEqual(created.slice(7, 7 + SUDO.length), SUDO)
    assert.deepEqual(created.slice(7 + SUDO.length), ['sh', '-c', 'umask 007; cd "$0" && exec "$@"', '/home/team-app/worktrees/app-42', 'env', 'SCRUM_STATE_DIR=/srv/app-state', 'SCRUM_NAME=app-42', 'claude', '-n', 'app-42', 'the ticket'])
  })

  it('makes the session where the harness is, since the user\'s folder may be closed to the harness\'s user', () => {
    const calls: string[][] = []
    tmuxHost((command, args) => (calls.push([command, ...args]), command === 'tmux' && args[0] === 'has-session' ? { status: 1, stdout: '', stderr: '' } : ok)).start('team', plan)
    assert.ok(!(calls[1] ?? []).includes('-c'), 'no folder is given')
    assert.deepEqual((calls[1] ?? []).slice(0, 5), ['tmux', 'new-session', '-d', '-s', 'team'])
  })

  it('leaves a long first message in the start folder of the user, readable and removable by the user\'s group and by no one else', () => {
    const folder = mkdtempSync(join(tmpdir(), 'scrum-start-user-'))
    mkdirSync(folder, { recursive: true })
    const long: LaunchPlan = { ...plan, argv: ['claude', '-n', 'app-42', `it's long ${'x'.repeat(9000)}`] }
    const calls: string[][] = []
    tmuxHost((command, args) => (calls.push([command, ...args]), ok), () => undefined, () => folder).start('team', long)
    const words = calls[1] ?? []
    const script = words.at(-1) ?? ''
    assert.equal(words.at(-2), 'sh')
    assert.ok(script.startsWith(`${folder}/start-`))
    assert.equal(statSync(script).mode & 0o777, 0o660)
    assert.match(readFileSync(script, 'utf8'), /^rm -f "\$0"\nexec claude -n app-42 '/)
    assert.ok(words.join(' ').length < 8100)
  })

  it('removes that script when tmux refuses the window', () => {
    const folder = mkdtempSync(join(tmpdir(), 'scrum-start-user-'))
    let script = ''
    const host = tmuxHost((_command, args) => {
      if (args[0] !== 'new-window') return ok
      script = args.at(-1) ?? ''
      return { status: 1, stdout: '', stderr: 'refused' }
    }, () => undefined, () => folder)
    assert.throws(() => host.start('team', { ...plan, argv: ['claude', 'x'.repeat(9000)] }))
    assert.ok(script.startsWith(folder))
    assert.equal(existsSync(script), false)
  })

  it('is the harness\'s own plain window for a plan with no user, as before', () => {
    const calls: string[][] = []
    tmuxHost((command, args) => (calls.push([command, ...args]), ok)).start('team', { ...plan, asUser: undefined })
    assert.deepEqual((calls[1] ?? []).slice(7, 10), ['-c', plan.dir, 'env'])
    assert.ok(!(calls[1] ?? []).includes('sudo'))
  })
})

describe('the plan of a ticket session of a machine with a user', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-os-user-'))
  const config = parseConfig({ ...base, launch: { tmuxSession: 't', defaults: { model: 'm' }, members: { Lead: { dir } } } }) as Config
  const launchers = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
  const plan = (user?: string) => planMember(config, 'app-42', '/srv/app-state', '/lead/bin:/usr/bin', launchers, { pickedEnv: { CLAUDE_CONFIG_DIR: '/lead/.claude-a' }, ticket: { dir, agent: 'AppWorker', message: 'go', ...(user === undefined ? {} : { user }) } })

  it('runs as the user, with the state folder of the team and none of the harness\'s account or PATH', () => {
    const planned = plan('team-app')
    assert.ok(!('problem' in planned))
    if ('problem' in planned) return
    assert.equal(planned.plan.asUser, 'team-app')
    assert.deepEqual(planned.plan.env, { SCRUM_STATE_DIR: '/srv/app-state', SCRUM_NAME: 'app-42' })
  })

  it('keeps the account the node picked and the PATH for a session with no user', () => {
    const planned = plan()
    assert.ok(!('problem' in planned))
    if ('problem' in planned) return
    assert.equal(planned.plan.asUser, undefined)
    assert.equal(planned.plan.env.CLAUDE_CONFIG_DIR, '/lead/.claude-a')
    assert.equal(planned.plan.env.PATH, '/lead/bin:/usr/bin')
  })
})

describe('the program runner for the worktrees', () => {
  const named = (machines: unknown) => parseConfig({ ...base, launch: { tmuxSession: 't', defaults: { model: 'm' }, members: { Lead: { dir: '/x' } }, ticket: { worktrees: '/w', repos: { app: '/r' }, agent: 'AppWorker', machines } } }) as Config

  it('is the user\'s on the machine that names one, by its listed name or its hostname, and the harness\'s own elsewhere', () => {
    const machines = { desk: { hostname: 'box', user: 'team-app' }, other: { user: 'team-web' } }
    assert.notEqual(runOfLocalUser(named(machines), 'box'), runOfLocalUser(named({}), 'box'))
    assert.equal(runOfLocalUser(named({}), 'box'), runOfLocalUser(named(machines), 'elsewhere'))
    assert.equal(runOfLocalUser(named(machines), 'desk').length, runOfLocalUser(named(machines), 'box').length)
  })
})

describe('what is run as the user', () => {
  it('makes and removes the key of the Worker as the user, which only that user can open', () => {
    const calls: string[][] = []
    const keys = agencyWorkerKeys((command, args) => (calls.push([command, ...args]), { status: 0, stdout: 'Its public key: PUB1\n', stderr: '' }))
    const plan = { agency: '/bin/agency', file: '/home/team-app/keys/acme@app@AppWorker.key', org: 'acme', team: 'app', worker: 'AppWorker', user: 'team-app' }
    assert.equal(keys.make(plan), 'PUB1')
    assert.deepEqual(calls[0], [...SUDO, '/bin/agency', 'agent-key', 'new', '--org', 'acme', '--team', 'app', '--as', 'AppWorker', '--out', plan.file])
    calls.length = 0
    const gone = agencyWorkerKeys((command, args) => (calls.push([command, ...args]), { status: args.includes('test') ? 1 : 0, stdout: '', stderr: '' }))
    assert.equal(gone.remove(plan), true)
    assert.deepEqual(calls, [[...SUDO, 'rm', '-f', plan.file], [...SUDO, 'test', '-e', plan.file]])
    const stays = agencyWorkerKeys(() => ({ status: 0, stdout: '', stderr: '' }))
    assert.equal(stays.remove(plan), false)
  })

  it('runs git for the worktrees as the user, with the group able to read what it makes, and the environment given as env', () => {
    const calls: { command: string; args: readonly string[]; input?: string }[] = []
    const run = runAsUser('team-app', (command, args, _timeout, input) => (calls.push({ command, args, ...(input === undefined ? {} : { input }) }), ok))
    run('git', ['-C', '/home/team-app/repos/app', 'status'], 1000, 'in', { GIT_X: '1' })
    assert.deepEqual([calls[0]?.command, ...(calls[0]?.args ?? [])], [...SUDO, 'sh', '-c', 'umask 027; exec "$@"', 'sh', 'env', 'GIT_X=1', 'git', '-C', '/home/team-app/repos/app', 'status'])
    assert.equal(calls[0]?.input, 'in')
    run('git', ['log'])
    assert.deepEqual(calls[1]?.args.slice(-4), ['umask 027; exec "$@"', 'sh', 'git', 'log'])
  })
})

describe('the setup script of a team\'s user', () => {
  const script = join(import.meta.dirname, '..', 'scripts', 'setup-team-user.sh')
  const printed = (...args: string[]): { status: number | null; lines: readonly string[]; stderr: string } => {
    const result = spawnSync('sh', [script, ...args], { encoding: 'utf8' })
    return { status: result.status, lines: result.stdout.split('\n'), stderr: result.stderr }
  }
  const forTeam = (user: string) => printed('--user', user, '--lead-user', 'lead', '--state-dir', `/srv/${user}-state`)

  it('prints what it would run, and sets no password: the account is locked and the harness\'s user reaches it by a rule that asks for none', () => {
    const { status, lines } = forTeam('team-app')
    assert.equal(status, 0)
    assert.ok(lines.includes('passwd -l team-app'))
    assert.ok(lines.some((line) => line.startsWith('useradd ') && line.includes('--create-home') && line.includes('team-app')))
    assert.ok(lines.some((line) => /sudoers\.d\/scrum-team-team-app$/.test(line) && line.includes('lead ALL=(team-app) NOPASSWD: ALL')))
    for (const line of lines) assert.doesNotMatch(line, /chpasswd|--password|useradd .* -p |passwd -[^l]/)
  })

  it('closes the folder of the agent keys to every account but the user, for each team, and opens no folder of one team to another', () => {
    const keysOf = (user: string): string => forTeam(user).lines.find((line) => line.includes('/agent-keys')) ?? ''
    assert.equal(keysOf('team-app'), 'install -d -m 700 -o team-app -g team-app /home/team-app/.local/share/agency/agent-keys')
    assert.equal(keysOf('team-web'), 'install -d -m 700 -o team-web -g team-web /home/team-web/.local/share/agency/agent-keys')
    for (const user of ['team-app', 'team-web']) {
      const folders = forTeam(user).lines.filter((line) => line.startsWith('install -d') || line.startsWith('chmod'))
      for (const line of folders) {
        assert.match(line, /-m (700|750|755|2770)|chmod 750/, line)
        if (!line.includes('/var/lib/scrum-start')) assert.doesNotMatch(line, /-m 7[0-7][5-7]|-m 2777|-m 2775/, line)
        if (line.includes(`team-${user === 'team-app' ? 'web' : 'app'}`)) assert.fail(`${line} names the other team`)
      }
      assert.ok(forTeam(user).lines.includes(`chmod 750 /home/${user}`), 'the group may enter the home, no other account')
    }
  })

  it('gives the harness state folder to the harness\'s user with the user\'s group able to write it, and no other account to open it', () => {
    assert.ok(forTeam('team-app').lines.includes('install -d -m 2770 -o lead -g team-app /srv/team-app-state'))
    assert.ok(forTeam('team-app').lines.includes('install -d -m 2770 -o lead -g team-app /var/lib/scrum-start/team-app'))
  })

  it('refuses root, a team\'s user that is the harness\'s own, a name that is no account name, and a state folder that is not an absolute path', () => {
    for (const args of [['--user', 'root', '--lead-user', 'lead'], ['--user', 'team-app', '--lead-user', 'root'], ['--user', 'lead', '--lead-user', 'lead'], ['--user', 'Team', '--lead-user', 'lead'], ['--user', 'a;b', '--lead-user', 'lead'], ['--user', 'team-app'], ['--user', 'team-app', '--lead-user', 'lead', '--state-dir', 'rel'], ['--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/a b'], ['--user', 'team-app', '--lead-user', 'lead', '--bogus']])
      assert.notEqual(printed(...args).status, 0, args.join(' '))
  })

  it('makes nothing without sudo when asked to apply', () => {
    if (process.getuid?.() === 0) return
    const result = printed('--user', 'team-app', '--lead-user', 'lead', '--apply')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /sudo/)
  })
})
