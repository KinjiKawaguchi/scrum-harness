import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { readDropJson, paths } from '../src/store.ts'
import { readAuthRefusals } from '../src/team/auth-refusal.ts'
import { readShellRuns } from '../src/team/shell-wait.ts'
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

  it('writes the script only to a name that is not there, so a link the user put in the folder is never written through', () => {
    const folder = mkdtempSync(join(tmpdir(), 'scrum-start-user-'))
    const elsewhere = join(mkdtempSync(join(tmpdir(), 'scrum-elsewhere-')), 'target')
    writeFileSync(elsewhere, 'untouched')
    symlinkSync(elsewhere, join(folder, 'start-fixed.sh'))
    const calls: string[][] = []
    const host = tmuxHost((command, args) => (calls.push([command, ...args]), ok), () => undefined, () => folder, () => 'fixed')
    assert.throws(() => host.start('team', { ...plan, argv: ['claude', 'x'.repeat(9000)] }), /EEXIST/)
    assert.equal(readFileSync(elsewhere, 'utf8'), 'untouched')
    assert.ok(!calls.some((call) => call[1] === 'new-window'))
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
    assert.deepEqual(planned.plan.env, { SCRUM_STATE_DIR: '/srv/app-state', SCRUM_NAME: 'app-42', SCRUM_DROP_DIR: '/srv/app-state/drop' })
  })

  it('keeps the account the node picked and the PATH for a session with no user', () => {
    const planned = plan()
    assert.ok(!('problem' in planned))
    if ('problem' in planned) return
    assert.equal(planned.plan.asUser, undefined)
    assert.equal(planned.plan.env.CLAUDE_CONFIG_DIR, '/lead/.claude-a')
    assert.equal(planned.plan.env.PATH, '/lead/bin:/usr/bin')
    assert.equal(planned.plan.env.SCRUM_DROP_DIR, undefined)
  })
})

describe('what a user\'s session reports, and how the harness reads it', () => {
  const folder = mkdtempSync(join(tmpdir(), 'scrum-drop-'))
  const FOREIGN = -1
  const file = (name: string, text: string): string => {
    const path = join(folder, name)
    writeFileSync(path, text)
    return path
  }

  it('is written under the drop folder only, and a session with none writes where it did', () => {
    const dropped = paths('/srv/app-state', '/srv/app-state/drop')
    assert.deepEqual([dropped.shellRuns, dropped.authRefusals, dropped.identity], ['/srv/app-state/drop/shell-runs', '/srv/app-state/drop/auth-refusals', '/srv/app-state/drop/identity'])
    const plain = paths('/srv/app-state', undefined)
    assert.deepEqual([plain.shellRuns, plain.authRefusals, plain.identity], ['/srv/app-state/cache/shell-runs', '/srv/app-state/cache/auth-refusals', '/srv/app-state/identity'])
    assert.deepEqual([plain.dropShellRuns, plain.dropAuthRefusals], ['/srv/app-state/drop/shell-runs', '/srv/app-state/drop/auth-refusals'])
  })

  it('is read as data from a plain file that has one name and is not the harness user\'s own', () => {
    assert.deepEqual(readDropJson(file('a.json', '{"x":1}'), null, FOREIGN), { x: 1 })
    assert.equal(readDropJson(file('own.json', '{"x":1}'), null), null, 'a file of the harness user\'s own, as a hard link to one of its files would be')
    assert.equal(readDropJson(file('bad.json', 'not json'), 'fallback', FOREIGN), 'fallback')
    assert.equal(readDropJson(join(folder, 'missing.json'), null, FOREIGN), null)
    assert.equal(readDropJson(folder, null, FOREIGN), null, 'a folder')
  })

  it('is never read through a link, a hard link, or a file that is too long', () => {
    const target = file('target.json', '{"x":2}')
    symlinkSync(target, join(folder, 'soft.json'))
    linkSync(target, join(folder, 'hard.json'))
    assert.equal(readDropJson(join(folder, 'soft.json'), null, FOREIGN), null)
    assert.equal(readDropJson(join(folder, 'hard.json'), null, FOREIGN), null)
    assert.equal(readDropJson(target, null, FOREIGN), null, 'the target now has two names')
    assert.equal(readDropJson(file('long.json', `{"x":"${'a'.repeat(70_000)}"}`), null, FOREIGN), null)
  })

  it('is not read by the lint readers when the file is the harness user\'s own: a note it made, or a link to one of its files', () => {
    const shells = mkdtempSync(join(tmpdir(), 'scrum-drop-shells-'))
    const note = { sessionId: 's1', name: 'app-42', pid: null, run: { since: new Date().toISOString(), command: 'pnpm' } }
    writeFileSync(join(shells, 's1.json'), JSON.stringify(note))
    assert.equal(readShellRuns(shells, new Date(), false).length, 1, 'read from a folder of its own')
    writeFileSync(join(shells, 's1.json'), JSON.stringify(note))
    assert.equal(readShellRuns(shells, new Date(), true).length, 0, 'ignored in a drop folder')
    const refusals = mkdtempSync(join(tmpdir(), 'scrum-drop-refusals-'))
    writeFileSync(join(refusals, 's1.json'), JSON.stringify({ sessionId: 's1', name: 'app-42', pid: null, at: new Date().toISOString(), login: '~/.claude' }))
    assert.equal(readAuthRefusals(refusals, new Date(), false).length, 1)
    assert.equal(readAuthRefusals(refusals, new Date(), true).length, 0)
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
    assert.ok(lines.some((line) => line.startsWith('useradd ') && line.includes('--create-home') && line.includes('--comment scrum-team-user:lead') && line.endsWith(' team-app')))
    assert.ok(lines.some((line) => /sudoers\.d\/scrum-team-team-app$/.test(line) && line.includes('lead ALL=(team-app) NOPASSWD: ALL')))
    for (const line of lines) assert.doesNotMatch(line, /chpasswd|--password|useradd .* -p |passwd -[^l]/)
  })

  it('closes the folder of the agent keys to every account but the user, for each team, and opens no folder of one team to another', () => {
    for (const user of ['team-app', 'team-web']) {
      const lines = forTeam(user).lines
      const other = user === 'team-app' ? 'team-web' : 'team-app'
      assert.ok(lines.some((line) => line.includes(`mkdir -p -m 700 '/home/${user}/.local/share/agency/agent-keys'`) && line.startsWith(`runuser -u ${user} --`)), 'the keys folder is made by the user, mode 700')
      assert.ok(lines.includes(`chmod 750 /home/${user}`), 'the group may enter the home, no other account')
      for (const line of lines) assert.ok(!line.includes(other), `${line} names the other team`)
      for (const line of lines.filter((one) => (one.startsWith('install -d') || one.startsWith('chmod')) && !one.endsWith(' /var/lib/scrum-start'))) assert.doesNotMatch(line, /-m \d?\d[0-7][1-7]\b|chmod \d?\d[0-7][1-7] /, `${line} opens a folder to every account`)
    }
  })

  it('makes the folders of the user\'s home as the user, so that a link the user put there cannot make root change another file', () => {
    const lines = forTeam('team-app').lines
    for (const folder of ['repos', 'worktrees', '.local/share/agency']) assert.ok(lines.some((line) => line.startsWith('runuser -u team-app --') && line.includes(`/home/team-app/${folder}`)), folder)
    assert.ok(!lines.some((line) => line.startsWith('install -d') && line.includes('/home/team-app/')), 'root makes nothing in the user\'s home')
  })

  it('keeps the state folder the harness user\'s, read by the user\'s group, and gives the user only sticky folders to write what its hooks report', () => {
    const lines = forTeam('team-app').lines
    assert.ok(lines.includes('install -d -m 750 -o lead -g team-app /srv/team-app-state'))
    assert.ok(lines.includes('install -d -m 750 -o lead -g team-app /srv/team-app-state/cache'))
    assert.ok(lines.includes('install -d -m 750 -o lead -g team-app /srv/team-app-state/log'))
    assert.ok(lines.includes('install -d -m 750 -o lead -g team-app /srv/team-app-state/drop'))
    for (const folder of ['shell-runs', 'auth-refusals', 'identity']) {
      assert.ok(lines.includes(`install -d -m 770 -o lead -g team-app /srv/team-app-state/drop/${folder}`), folder)
      assert.ok(lines.includes(`chmod 3770 /srv/team-app-state/drop/${folder}`), `${folder} is sticky`)
    }
    for (const folder of ['team', 'identity', 'cache/shell-runs', 'cache/auth-refusals']) assert.ok(!lines.some((line) => line.includes(`/srv/team-app-state/${folder}`)), `${folder} of the harness user is not open to the user`)
    assert.ok(lines.some((line) => line.startsWith('runuser -u lead --') && line.includes('chmod 660 \'/srv/team-app-state/log/errors.log\'')), 'the one shared file is the harness user\'s, the group writes it')
    assert.ok(lines.includes('install -d -m 770 -o lead -g team-app /var/lib/scrum-start/team-app'))
    assert.ok(lines.includes('chmod 2770 /var/lib/scrum-start/team-app'))
    assert.ok(!lines.some((line) => /-m 77\d|chmod [23]?77\d/.test(line) && line.includes('/srv/team-app-state ')), 'the state folder itself is never open to the group for writing')
  })

  it('refuses an account that exists and was not made by the script, whatever it is, and the account of the harness itself', () => {
    const own = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim()
    for (const existing of [own, 'nobody'].filter((name) => /^[a-z_][a-z0-9_-]{0,31}$/.test(name) && name !== 'lead')) {
      const result = printed('--user', existing, '--lead-user', 'lead', '--state-dir', '/srv/x')
      assert.equal(result.status, 2, existing)
      assert.match(result.stderr, /was not made by this script|below 1000|another account/, existing)
      assert.equal(result.lines.filter((line) => line !== '').length, 0, 'nothing is printed to run')
    }
  })

  it('refuses root, a team\'s user that is the harness\'s own, a name that is no account name, and a state folder that is not an absolute path', () => {
    for (const args of [['--user', 'root', '--lead-user', 'lead'], ['--user', 'team-app', '--lead-user', 'root'], ['--user', 'lead', '--lead-user', 'lead'], ['--user', 'Team', '--lead-user', 'lead'], ['--user', 'a;b', '--lead-user', 'lead'], ['--user', 'team-app'], ['--user', 'team-app', '--lead-user', 'lead', '--state-dir', 'rel'], ['--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/a b'], ['--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/a/../etc'], ['--user', 'team-app', '--lead-user', 'lead', '--bogus']])
      assert.notEqual(printed(...args).status, 0, args.join(' '))
  })

  it('refuses a state folder that already exists and was not made by the script for that user', { skip: process.platform !== 'linux' }, () => {
    const folder = mkdtempSync(join(tmpdir(), 'scrum-state-'))
    assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', folder).status, 2)
    writeFileSync(join(folder, '.scrum-team-state'), 'team-web\n')
    assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', folder).status, 2)
    writeFileSync(join(folder, '.scrum-team-state'), 'team-app\n')
    assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', folder).status, 0)
  })

  it('makes nothing without sudo when asked to apply', () => {
    if (process.getuid?.() === 0) return
    const result = printed('--user', 'team-app', '--lead-user', 'lead', '--apply')
    assert.equal(result.status, 2)
    assert.match(result.stderr, /sudo/)
  })
})

// Two real accounts are needed to show that the user cannot reach the harness user's files: set SCRUM_TWO_ACCOUNTS=<harness user>:<team user> and SCRUM_TWO_ACCOUNTS_STATE=<the
// state folder the script made>. The `team-user` job of the workflow makes both with the script, with `--apply`, and runs this.
const accounts = process.env.SCRUM_TWO_ACCOUNTS?.split(':')
const state = process.env.SCRUM_TWO_ACCOUNTS_STATE
describe('the team\'s user on a machine set up by the script', { skip: accounts?.length !== 2 || state === undefined }, () => {
  const [, team = ''] = accounts ?? []
  const root = state ?? ''
  const asTeam = (...command: string[]): number | null => spawnSync('sudo', ['-n', '-u', team, '--', ...command], { encoding: 'utf8' }).status
  const lay = (relative: string, text: string): string => {
    const path = join(root, relative)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text, { mode: 0o640 })
    return path
  }

  it('cannot write, rename, remove or link over the harness user\'s files: the configuration, the records, the shell patterns, the messages, the mark of the script', () => {
    const files = ['config.json', 'cache/ticket-sessions.json', 'cache/shell-patterns', 'talk/inbox.json'].map((name) => lay(name, 'original'))
    files.push(join(root, '.scrum-team-state'))
    for (const file of files) {
      const before = readFileSync(file, 'utf8')
      assert.notEqual(asTeam('sh', '-c', `echo x > '${file}'`), 0, `write ${file}`)
      assert.notEqual(asTeam('mv', file, `${file}.moved`), 0, `mv ${file}`)
      assert.notEqual(asTeam('rm', file), 0, `rm ${file}`)
      assert.notEqual(asTeam('ln', '-sf', '/etc/passwd', file), 0, `ln -sf ${file}`)
      assert.notEqual(asTeam('ln', file, `${file}.hard`), 0, `ln ${file}`)
      assert.equal(readFileSync(file, 'utf8'), before, file)
    }
    for (const folder of ['', 'cache', 'log', 'drop']) assert.notEqual(asTeam('touch', join(root, folder, 'planted')), 0, `touch in ${folder}`)
    assert.notEqual(asTeam('mv', join(root, 'cache'), join(root, 'cache2')), 0)
  })

  it('writes what it reports in the drop folders, and cannot rename or remove the harness user\'s file there', () => {
    const ours = lay('drop/shell-runs/l-owned.json', '{}')
    assert.notEqual(asTeam('mv', ours, `${ours}.moved`), 0)
    assert.notEqual(asTeam('rm', ours), 0)
    assert.notEqual(asTeam('sh', '-c', `echo x > '${ours}'`), 0)
    const note = join(root, 'drop', 'shell-runs', 'u1.json')
    const body = JSON.stringify({ sessionId: 'u1', name: 'app-42', pid: null, run: { since: new Date().toISOString(), command: 'pnpm' } })
    assert.equal(asTeam('sh', '-c', `printf '%s' '${body}' > '${note}'`), 0)
    assert.deepEqual(readShellRuns(join(root, 'drop', 'shell-runs'), new Date(), true).map((one) => one.name), ['app-42'])
    assert.equal(asTeam('rm', note), 0)
    assert.equal(asTeam('sh', '-c', `echo x >> '${join(root, 'log', 'errors.log')}'`), 0)
    assert.notEqual(asTeam('rm', join(root, 'log', 'errors.log')), 0)
  })

  it('cannot make the harness user read a link or a hard link of its own file as a report, or write through one', () => {
    const secret = lay('cache/secret.json', '{"sessionId":"s","name":"leaked","pid":null,"run":{"since":"2026-01-01T00:00:00Z","command":"x"}}')
    const drop = join(root, 'drop', 'shell-runs')
    assert.equal(asTeam('ln', '-s', secret, join(drop, 'soft.json')), 0)
    asTeam('ln', secret, join(drop, 'hard.json'))
    assert.equal(readDropJson(join(drop, 'soft.json'), null), null)
    assert.equal(readDropJson(join(drop, 'hard.json'), null), null)
    assert.deepEqual(readShellRuns(drop, new Date(), true), [])
    assert.equal(readFileSync(secret, 'utf8').includes('leaked'), true, 'the file is as it was')
    asTeam('rm', '-f', join(drop, 'soft.json'), join(drop, 'hard.json'))
  })

  it('has a start folder it can write and empty, and a folder above it it cannot write; and its key folder is closed to the harness user as to any other account', () => {
    const start = `/var/lib/scrum-start/${team}`
    assert.equal(asTeam('sh', '-c', `echo x > '${start}/probe.sh' && rm '${start}/probe.sh'`), 0)
    assert.notEqual(asTeam('touch', '/var/lib/scrum-start/planted'), 0)
    const keys = `/home/${team}/.local/share/agency/agent-keys`
    assert.equal(asTeam('sh', '-c', `echo key > '${keys}/probe.key'`), 0)
    assert.throws(() => readdirSync(keys), /EACCES/)
    assert.equal(asTeam('rm', `${keys}/probe.key`), 0)
  })
})
