import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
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
    assert.ok(!calls.some((call) => call.includes('set-option')), 'the owner\'s setting of the server is left as it is')
    const created = calls[1] ?? []
    assert.deepEqual(created.slice(0, 7), ['tmux', 'new-window', '-d', '-t', '=team', '-n', 'app-42'])
    assert.notEqual(created[7], '-c', 'the folder is the user\'s, which the harness\'s own user may not enter')
    assert.deepEqual(created.slice(7, 7 + SUDO.length), SUDO)
    assert.deepEqual(created.slice(7 + SUDO.length), ['sh', '-c', 'umask 007; cd "$0" && exec "$@"', '/home/team-app/worktrees/app-42', 'env', 'SCRUM_STATE_DIR=/srv/app-state', 'SCRUM_NAME=app-42', 'claude', '-n', 'app-42', 'the ticket'])
  })

  it('reads whether the server passes what a program writes to the clipboard, and changes nothing', () => {
    const answers: Record<string, string> = { on: 'on', external: 'external', off: 'off' }
    for (const [shown, expected] of [['on', true], ['external', false], ['off', false]] as const) {
      const calls: string[][] = []
      const host = tmuxHost((command, args) => (calls.push([command, ...args]), { status: 0, stdout: `${answers[shown]}\n`, stderr: '' }))
      assert.equal(host.clipboardAcceptsPrograms?.(), expected, shown)
      assert.deepEqual(calls, [['tmux', 'show-options', '-sv', 'set-clipboard']])
    }
    assert.equal(tmuxHost(() => ({ status: 1, stdout: '', stderr: 'no server' })).clipboardAcceptsPrograms?.(), null)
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
    const gone = agencyWorkerKeys((command, args) => (calls.push([command, ...args]), { status: 0, stdout: '', stderr: '' }))
    assert.equal(gone.remove(plan), null)
    assert.deepEqual(calls, [[...SUDO, 'rm', '-f', plan.file], [...SUDO, 'sh', '-c', '[ -x "$1" ] && [ ! -e "$2" ]', 'sh', '/home/team-app/keys', plan.file]])
    // The file is still there, the folder is closed to the user, or `sudo` is refused: each ends the look with a failure, and none of them says the file is gone.
    const unseen = agencyWorkerKeys(() => ({ status: 1, stdout: '', stderr: 'sudo: a password is required' }))
    assert.ok(unseen.remove(plan)?.includes(`sudo -u 'team-app' rm -- '${plan.file}'`))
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
    assert.ok(lines.some((line) => line.startsWith('useradd ') && line.includes('--create-home') && line.includes('--comment scrum-team-user=lead') && line.endsWith(' team-app')))
    assert.ok(lines.some((line) => /^install -m 440 -o root -g root .* \/etc\/sudoers\.d\/scrum-team-team-app$/.test(line)))
    assert.ok(lines.includes('  rule: lead ALL=(team-app) NOPASSWD: ALL'))
    assert.ok(lines.some((line) => line.startsWith('runuser -u lead -- sh -c') && line.includes("id -u 'team-app'") && line.endsWith("/team-uid'")), 'the id of the user is written, as the harness user, for the reader of the drop folders')
    for (const line of lines) assert.doesNotMatch(line, /chpasswd|--password|useradd .* -p |passwd -[^l]/)
  })

  it('reads the sudo configuration before it changes anything, so that a fault that was there already is not taken for the fault of its rule', () => {
    const { lines } = forTeam('team-app')
    const check = lines.indexOf('visudo -c')
    assert.ok(check >= 0, 'the configuration is read')
    for (const first of [(line: string) => line.startsWith('useradd '), (line: string) => line.startsWith('passwd -l'), (line: string) => line.startsWith('install '), (line: string) => line.startsWith('usermod ')]) assert.ok(lines.findIndex(first) > check)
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
    for (const folder of ['', '/cache', '/log', '/drop']) assert.ok(lines.includes(`chmod 2750 /srv/team-app-state${folder}`), `the group bit is set on ${folder || 'the state folder'}`)
    assert.ok(lines.some((line) => line.startsWith('runuser -u lead --') && line.includes('chgrp \'team-app\' \'/srv/team-app-state/config.json\'') && line.includes('chmod 640 \'/srv/team-app-state/config.json\'') && line.includes('! -L')), 'the configuration is given the group and mode, as the harness user, and never through a link')
    assert.ok(lines.includes('install -d -m 750 -o lead -g team-app /srv/team-app-state/drop/inbox'), 'the frames for the sessions are the harness user\'s alone to write')
    assert.ok(lines.includes('chmod 2750 /srv/team-app-state/drop/inbox'))
    for (const folder of ['shell-runs', 'auth-refusals', 'identity', 'sessions', 'shown', 'replies']) {
      assert.ok(lines.includes(`install -d -m 770 -o lead -g team-app /srv/team-app-state/drop/${folder}`), folder)
      assert.ok(lines.includes(`chmod 3770 /srv/team-app-state/drop/${folder}`), `${folder} is sticky`)
    }
    for (const folder of ['team', 'identity', 'cache/shell-runs', 'cache/auth-refusals']) assert.ok(!lines.some((line) => line.includes(`/srv/team-app-state/${folder}`)), `${folder} of the harness user is not open to the user`)
    assert.ok(lines.some((line) => line.startsWith('runuser -u lead --') && line.includes('chmod 660 \'/srv/team-app-state/log/errors.log\'')), 'the one shared file is the harness user\'s, the group writes it')
    assert.ok(lines.includes('install -d -m 770 -o lead -g team-app /var/lib/scrum-start/team-app'))
    assert.ok(lines.includes('chmod 2770 /var/lib/scrum-start/team-app'))
    assert.ok(!lines.some((line) => /-m 77\d|chmod [23]?77\d/.test(line) && line.includes('/srv/team-app-state ')), 'the state folder itself is never open to the group for writing')
  })

  it('says so when the home folder of the harness user can be entered by other accounts, and not when it cannot', () => {
    const bin = mkdtempSync(join(tmpdir(), 'scrum-getent-'))
    const home = mkdtempSync(join(tmpdir(), 'scrum-lead-home-'))
    writeFileSync(join(bin, 'getent'), `#!/bin/sh\n[ "$2" = lead ] && echo "lead:x:1000:1000::${home}:/bin/sh"\nexit 0\n`, { mode: 0o755 })
    const run = () => spawnSync('sh', [script, '--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/srv/app-state'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
    chmodSync(home, 0o751)
    assert.match(run().stderr, /warning: the home folder of lead .* can be entered by other accounts; make it mode 750 or 700/)
    for (const mode of [0o750, 0o700]) {
      chmodSync(home, mode)
      assert.doesNotMatch(run().stderr, /warning: the home folder/, mode.toString(8))
    }
    chmodSync(home, 0o755)
    assert.match(run().stderr, /warning: the home folder/)
  })

  it('checks as the team\'s user that it reaches the state folder and the checkout it runs, and takes the checkout from the option or from where the script is', () => {
    const named = printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/srv/app-state', '--checkout', '/opt/scrum-harness').lines
    assert.ok(named.includes('runuser -u team-app -- test -x /srv/app-state'))
    assert.ok(named.includes('runuser -u team-app -- test -x /opt/scrum-harness/bin/scrum'))
    const own = printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/srv/app-state').lines
    assert.ok(own.includes(`runuser -u team-app -- test -x ${join(import.meta.dirname, '..')}/bin/scrum`), 'the checkout the script is in')
    assert.ok(named.includes('runuser -u team-app -- env PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin /opt/scrum-harness/bin/scrum help'), 'the program is run as the user, so that what it reads is checked too')
    assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--checkout', 'opt/scrum-harness').status, 2)
    assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--checkout', '/opt/a b').status, 2)
  })

  it('checks as the team\'s user every path of the machine\'s entry it is given, to be run or entered (--needs) or read (--reads), and takes only plain absolute ones', () => {
    const lines = printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/srv/app-state', '--needs', '/opt/agency/bin/agency', '--needs', '/opt/tools', '--reads', '/opt/agency/data').lines
    for (const expected of ['runuser -u team-app -- test -x /opt/agency/bin/agency', 'runuser -u team-app -- test -x /opt/tools', 'runuser -u team-app -- test -r /opt/agency/data']) assert.ok(lines.includes(expected), expected)
    for (const bad of [['--needs', 'agency'], ['--needs', '/opt/../etc'], ['--reads', '/opt/a b'], ['--reads', "/opt/a'b"], ['--needs', '']]) assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', ...bad).status, 2, bad.join(' '))
  })

  it('reads and runs what --needs names, and takes no pattern in a path for a list of files', () => {
    const lines = printed('--user', 'team-app', '--lead-user', 'lead', '--needs', '/opt/agency/bin/agency-mcp-key.sh').lines
    assert.ok(lines.includes('runuser -u team-app -- test -x /opt/agency/bin/agency-mcp-key.sh'))
    assert.ok(lines.includes('runuser -u team-app -- test -r /opt/agency/bin/agency-mcp-key.sh'), 'a script is read by its interpreter')
    for (const pattern of ['/*', '/etc/p*', '/o?t', '/[a]']) {
      const refused = printed('--user', 'team-app', '--lead-user', 'lead', '--needs', pattern)
      assert.equal(refused.status, 2, pattern)
      assert.match(refused.stderr, /may hold only letters/, pattern)
    }
  })

  it('makes a tools folder the harness\'s own, puts it first on the path of the sessions of the team\'s user only, and says so in the sudo rule', () => {
    const lines = printed('--user', 'team-app', '--lead-user', 'lead', '--tools-dir', '/srv/scrum-tools', '--checkout', '/srv/scrum-tools/scrum-harness').lines
    assert.ok(lines.some((line) => /^install -d -m 755 -o lead -g \S+ \/srv\/scrum-tools$/.test(line)), lines.join('\n'))
    assert.ok(lines.some((line) => /^install -d -m 755 -o lead -g \S+ \/srv\/scrum-tools\/bin$/.test(line)))
    assert.ok(lines.includes('runuser -u team-app -- test -x /srv/scrum-tools/bin'))
    const path = '/srv/scrum-tools/bin:/home/team-app/.local/bin:/home/team-app/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
    assert.ok(lines.includes(`runuser -u team-app -- env PATH=${path} /srv/scrum-tools/scrum-harness/bin/scrum help`), 'the check runs with the path the sessions will have')
    // The rule is printed by the function that writes it, so these are the lines of the file, and the second is for the team's user alone (`>`), never for every run-as user.
    assert.deepEqual(lines.filter((line) => line.startsWith('  rule: ')), ['  rule: lead ALL=(team-app) NOPASSWD: ALL', `  rule: Defaults>team-app secure_path="${path}"`])
    assert.deepEqual(printed('--user', 'team-app', '--lead-user', 'lead').lines.filter((line) => line.startsWith('  rule: ')), ['  rule: lead ALL=(team-app) NOPASSWD: ALL'], 'no tools folder, no path of its own')
    for (const bad of ['tools', '/opt/../x', '/opt/a b', '/opt/a*']) assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--tools-dir', bad).status, 2, bad)
  })

  it('refuses a tools folder under a folder that others can write, since a folder they can write could be swapped for a link, and one under a folder that is closed to them is fine', { skip: !/^[a-z_][a-z0-9_-]{0,31}$/.test(userInfo().username) }, () => {
    const me = userInfo().username
    const open = mkdtempSync(join(tmpdir(), 'scrum-tools-ancestor-'))
    chmodSync(open, 0o777)
    const refused = printed('--user', 'team-app', '--lead-user', me, '--tools-dir', join(open, 'tools'))
    assert.equal(refused.status, 2, refused.stderr)
    assert.match(refused.stderr, /can be written by the group or others/)
    chmodSync(open, 0o755)
    assert.equal(printed('--user', 'team-app', '--lead-user', me, '--tools-dir', join(open, 'tools')).status, 0)
  })

  it('looks at the nearest folder of the state folder that is there before it makes anything, so that nothing is made under a folder that is closed to the user', () => {
    const lines = printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', '/srv/app-state').lines
    const looked = lines.findIndex((line) => line.startsWith('runuser -u team-app -- test -x /') && line.split(' ').length === 7)
    const made = lines.findIndex((line) => line.includes('mkdir -p'))
    assert.ok(looked >= 0 && made > looked, lines.join('\n'))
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
    // The script refuses a state folder whose parent is not root's (or the harness user's), so the folder is made in /tmp itself and not in the folder of this test process.
    const folder = mkdtempSync(join('/tmp', 'scrum-state-'))
    const refused = (): void => {
      const result = printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', folder)
      assert.equal(result.status, 2)
      assert.match(result.stderr, /was not made by this script/)
    }
    try {
      refused()
      writeFileSync(join(folder, '.scrum-team-state'), 'team-web\n')
      refused()
      writeFileSync(join(folder, '.scrum-team-state'), 'team-app\n')
      assert.equal(printed('--user', 'team-app', '--lead-user', 'lead', '--state-dir', folder).status, 0)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('makes nothing without sudo when asked to apply', () => {
    if (process.getuid?.() === 0) return
    const result = printed('--user', 'team-app', '--lead-user', 'lead', '--apply')
    assert.equal(result.status, 2)
    assert.match(result.stderr, /sudo/)
  })
})
