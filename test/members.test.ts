import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { tmuxHost } from '../src/adapters/tmux/host.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import { parseLaunch, readLaunch } from '../src/members/config.ts'
import { formatReport, memberReport } from '../src/members/list.ts'
import { planMember } from '../src/members/plan.ts'
import type { LaunchPlan } from '../src/ports/index.ts'
import type { SessionSignal } from '../src/team/types.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base } from './helpers.ts'

const LAUNCHERS = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }
const LAUNCH = {
  tmuxSession: 'team',
  defaults: { model: 'model-a', effort: 'high' },
  members: { SWE1: { dir: '~/work/swe1', brief: '/briefs/SWE1.txt' }, SWE2: { dir: '/work/swe2', model: 'model-b', permissions: 'skip' } },
  ignoreWindows: ['home'],
}
const config: Config = { ...base, launch: parseLaunch(LAUNCH) }

const signal = (name: string, state: SessionSignal['state'], isAlive = true): SessionSignal => ({ sessionId: `s-${name}`, name, state, since: '2026-10-08T05:00:00.000Z', updatedAt: '2026-10-08T05:00:00.000Z', isAlive, nameSince: '2026-10-08T04:00:00.000Z' })

describe('the launch section', () => {
  it('reads the tmux session, the defaults, the members, and the windows to ignore', () => {
    assert.deepEqual(parseLaunch(LAUNCH)?.members.SWE2, { dir: '/work/swe2', model: 'model-b', permissions: 'skip' })
    assert.deepEqual([parseLaunch(LAUNCH)?.tmuxSession, parseLaunch(LAUNCH)?.defaults, parseLaunch(LAUNCH)?.ignoreWindows], ['team', { model: 'model-a', effort: 'high' }, ['home']])
    assert.deepEqual(parseLaunch({ tmuxSession: 'team', members: {} })?.ignoreWindows, [])
  })

  const refused: readonly (readonly [string, unknown])[] = [
    ['no section', undefined],
    ['a tmux session that is not a plain name (it would be a tmux target)', { ...LAUNCH, tmuxSession: 'a:b' }],
    ['a model with a space', { ...LAUNCH, defaults: { model: 'model a' } }],
    ['a member name with a slash', { ...LAUNCH, members: { 'a/b': {} } }],
    ['ignoreWindows that is not a list of names', { ...LAUNCH, ignoreWindows: 'home' }],
  ]
  for (const [name, raw] of refused) {
    it(`ignores the section for ${name}, so the other features keep working`, () => {
      assert.equal(parseLaunch(raw), undefined)
    })
  }

  const leavesOut: readonly (readonly [string, unknown])[] = [
    ['a relative directory', { dir: 'work/swe1' }],
    ['a key that is not known (a misspelling would be ignored)', { directory: '/x' }],
    ['a product that is not supported', { product: 'other' }],
    ['permissions that are not ask or skip', { permissions: 'all' }],
  ]
  for (const [name, entry] of leavesOut) {
    it(`leaves out only the member whose entry has ${name}, and says so`, () => {
      const read = readLaunch({ ...LAUNCH, members: { SWE1: entry, SWE2: { dir: '/x' } } })
      assert.deepEqual(Object.keys(read.launch?.members ?? {}), ['SWE2'])
      assert.deepEqual(read.problems.map((problem) => problem.member), ['SWE1'])
      assert.match(read.problems[0]?.text ?? '', /^launch\.members\.SWE1\./)
    })
  }

  it('is carried by the configuration', () => {
    assert.equal(parseConfig({ ...base, launch: LAUNCH })?.launch?.tmuxSession, 'team')
    assert.equal(parseConfig({ ...base, launch: { tmuxSession: 'a:b', members: {} } })?.launch, undefined)
  })
})

describe('the report of what is configured against what runs', () => {
  const named = ['TechLead', 'SWE1', 'SWE2', 'SWE3']

  it('marks a member as running by its window or its live session, and the others as not running', () => {
    const report = memberReport(config, ['TechLead', 'SWE1', 'home'], [signal('SWE2', 'busy'), signal('SWE3', 'idle', false)])
    assert.deepEqual(report.rows.map((row) => [row.name, row.isRunning, row.state]), [['TechLead', true, 'unknown'], ['SWE1', true, 'unknown'], ['SWE2', true, 'busy'], ['SWE3', false, 'unknown']])
    assert.deepEqual(named, report.rows.map((row) => row.name))
  })

  it('lists a window that is not in the configuration, except the ones to ignore', () => {
    const report = memberReport(config, ['TechLead', 'home', 'Stray', 'SWE1'], [])
    assert.deepEqual(report.unlisted, ['Stray'])
  })

  it('names the liaison when alerts name one, once even when it is also a member', () => {
    const withLiaison: Config = { ...config, alerts: { enabled: true, liaison: 'Liaison' } as never }
    assert.deepEqual(memberReport(withLiaison, [], []).rows.map((row) => row.name), [...named, 'Liaison'])
    assert.deepEqual(memberReport({ ...withLiaison, members: ['SWE1', 'Liaison'] }, [], []).rows.map((row) => row.name), ['TechLead', 'SWE1', 'Liaison'])
  })

  it('says so when the host\'s windows could not be read, and judges by the session records only', () => {
    const report = memberReport(config, null, [signal('SWE1', 'idle')])
    assert.equal(report.isHostKnown, false)
    assert.match(formatReport(report), /could not be read/)
    assert.deepEqual(report.rows.find((row) => row.name === 'SWE1')?.isRunning, true)
  })

  it('prints the drift both ways, or that there is none', () => {
    const drifting = formatReport(memberReport(config, ['TechLead', 'SWE1', 'Stray'], [signal('SWE2', 'busy')]))
    assert.match(drifting, /running but not in the configuration: Stray/)
    assert.match(drifting, /listed but not running: SWE3/)
    const calm = formatReport(memberReport({ ...config, members: ['SWE1'] }, ['TechLead', 'SWE1'], []))
    assert.match(calm, /no drift/)
  })
})

describe('the tmux host', () => {
  const run = (status: number | null, stdout = '') => () => ({ status, stdout, stderr: '' })

  it('lists the names of the windows of a session, and asks for that session exactly', () => {
    const calls: string[][] = []
    const host = tmuxHost((command, args) => {
      calls.push([command, ...args])
      return { status: 0, stdout: 'home\nSWE1\n\n', stderr: '' }
    })
    assert.deepEqual(host.windows('team'), ['home', 'SWE1'])
    assert.deepEqual(calls, [['tmux', 'list-windows', '-t', '=team', '-F', '#{window_name}']])
  })

  it('is null when there is no such session, or no tmux', () => {
    assert.equal(tmuxHost(run(1)).windows('team'), null)
    assert.equal(tmuxHost(run(null)).windows('team'), null)
  })
})

describe('scrum member', () => {
  it('lists the report with the host\'s windows and the session records', () => {
    const ports = fakePorts({ members: { windows: (session) => (session === 'team' ? ['TechLead', 'SWE1'] : null), start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, sessions: { find: () => ({ name: null, pid: null }), signals: () => [signal('SWE2', 'waiting')] } })
    const text = memberCommand(config, ports, ['list'])
    assert.match(text, /SWE2\s+member\s+running \(waiting\) \[no window\]/)
    assert.match(text, /listed but not running: SWE3/)
  })

  it('does not ask the host without a launch section, and shows the usage for anything else', () => {
    const ports = fakePorts({ members: { windows: () => assert.fail('the host must not be asked'), start: () => undefined, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined } })
    assert.match(memberCommand(base, ports, ['list']), /could not be read/)
    assert.match(memberCommand(config, ports, []), /scrum member: /)
  })
})

describe('starting a member', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'scrum-member-start-'))
  const SECRET_BRIEF = 'You are SWE1. SECRET-BRIEF-TEXT'

  /** A launch section whose members have real directories and briefs. */
  function launchConfig(extra: Record<string, unknown> = {}): Config {
    const swe1 = dir()
    const briefFile = join(dir(), 'SWE1.txt')
    writeFileSync(briefFile, `${SECRET_BRIEF}\n`)
    const launch = parseLaunch({ tmuxSession: 'team', defaults: { model: 'model-a', effort: 'high' }, members: { SWE1: { dir: swe1, brief: briefFile, ...extra }, SWE2: { dir: dir() } }, ignoreWindows: ['home'] })
    return { ...base, launch }
  }
  const hostOf = (windows: readonly string[] | null, started: LaunchPlan[]) => ({ windows: () => windows, start: (_session: string, plan: LaunchPlan) => void started.push(plan), stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined })
  const portsOf = (windows: readonly string[] | null, started: LaunchPlan[], signals: readonly SessionSignal[] = []) =>
    fakePorts({ members: hostOf(windows, started), launchers: LAUNCHERS, sessions: { find: () => ({ name: null, pid: null }), signals: () => signals } })

  it('plans a member from its settings: the directory, the environment that makes it report to this team, and its product\'s command line', () => {
    const config = launchConfig()
    const planned = planMember(config, 'SWE1', '/state/team', '/usr/bin:/opt/bin', LAUNCHERS)
    assert.ok('plan' in planned)
    assert.deepEqual(planned.plan.argv, ['claude', '-n', 'SWE1', '--model', 'model-a', '--effort', 'high', SECRET_BRIEF])
    assert.deepEqual(planned.plan.env, { SCRUM_STATE_DIR: '/state/team', SCRUM_NAME: 'SWE1', CARGO_TARGET_DIR: '/state/team/cargo-target/SWE1', CARGO_INCREMENTAL: '0', PATH: '/usr/bin:/opt/bin' })
    assert.equal(planned.plan.dir, config.launch?.members.SWE1?.dir)
  })

  it('lets the member\'s own settings win over the defaults, adds its Claude Code configuration directory, and skips prompts only when told', () => {
    const planned = planMember(launchConfig({ model: 'model-b', configDir: '/data/claude-b', permissions: 'skip' }), 'SWE1', '/s', undefined, LAUNCHERS)
    assert.ok('plan' in planned)
    assert.deepEqual(planned.plan.argv.slice(0, 6), ['claude', '--dangerously-skip-permissions', '-n', 'SWE1', '--model', 'model-b'])
    assert.deepEqual(planned.plan.env, { SCRUM_STATE_DIR: '/s', SCRUM_NAME: 'SWE1', CARGO_TARGET_DIR: '/s/cargo-target/SWE1', CARGO_INCREMENTAL: '0', CLAUDE_CONFIG_DIR: '/data/claude-b' })
    assert.equal(planMember(launchConfig(), 'SWE1', '/s', undefined, LAUNCHERS).hasOwnProperty('plan'), true)
    const asks = planMember(launchConfig(), 'SWE1', '/s', undefined, LAUNCHERS)
    assert.equal('plan' in asks && asks.plan.argv.includes('--dangerously-skip-permissions'), false)
  })

  it('says what is missing: a directory that is not set or not there, and a brief that cannot be read', () => {
    const config = launchConfig()
    assert.match((planMember(config, 'Nobody', '/s', undefined, LAUNCHERS) as { problem: string }).problem, /has no directory/)
    const gone: Config = { ...config, launch: parseLaunch({ tmuxSession: 'team', members: { SWE1: { dir: '/nonexistent/dir' }, SWE2: { dir: dir(), brief: '/nonexistent/brief.txt' } } }) }
    assert.match((planMember(gone, 'SWE1', '/s', undefined, LAUNCHERS) as { problem: string }).problem, /does not exist: \/nonexistent\/dir/)
    assert.match((planMember(gone, 'SWE2', '/s', undefined, LAUNCHERS) as { problem: string }).problem, /brief of SWE2 cannot be read/)
  })

  it('starts the members named, through the host, in the launch section\'s session', () => {
    const started: LaunchPlan[] = []
    const text = memberCommand(launchConfig(), portsOf(['home'], started), ['start', 'SWE1'], {})
    assert.match(text, /^SWE1: started in /)
    assert.deepEqual(started.map((one) => [one.name, one.env.SCRUM_NAME]), [['SWE1', 'SWE1']])
  })

  it('starts every member that has launch settings with --all, and leaves one that already runs alone', () => {
    const started: LaunchPlan[] = []
    const config = launchConfig()
    const named: Config = { ...config, members: ['SWE1', 'SWE2'] }
    const text = memberCommand(named, portsOf(['home', 'SWE1'], started), ['start'], { all: true })
    assert.match(text, /SWE1: already runs, left alone/)
    assert.match(text, /SWE2: started/)
    assert.deepEqual(started.map((one) => one.name), ['SWE2'])
  })

  it('treats a live session without a window as running too', () => {
    const started: LaunchPlan[] = []
    const live: SessionSignal = { sessionId: 's', name: 'SWE1', state: 'busy', since: '2026-10-08T05:00:00.000Z', updatedAt: '2026-10-08T05:00:00.000Z', isAlive: true, nameSince: '2026-10-08T04:00:00.000Z' }
    assert.match(memberCommand(launchConfig(), portsOf(['home'], started, [live]), ['start', 'SWE1'], {}), /already runs/)
    assert.deepEqual(started, [])
  })

  it('prints what would run with --dry-run, and starts nothing; neither the brief nor the PATH is shown', () => {
    const started: LaunchPlan[] = []
    const text = memberCommand(launchConfig(), portsOf(['home'], started), ['start', 'SWE1'], { 'dry-run': true })
    assert.deepEqual(started, [])
    assert.match(text, /env SCRUM_STATE_DIR=\S+ SCRUM_NAME=SWE1 CARGO_TARGET_DIR=\S+ CARGO_INCREMENTAL=0 PATH=<this process's PATH> claude -n SWE1 --model model-a --effort high <brief: \d+ characters>/)
    assert.equal(text.includes('SECRET-BRIEF-TEXT'), false)
  })

  it('refuses a name that is not in the configuration, nothing to start, and no launch section', () => {
    const ports = portsOf(['home'], [])
    assert.match(memberCommand(launchConfig(), ports, ['start', 'Stranger'], {}), /not in the configuration.*Stranger/)
    assert.match(memberCommand(launchConfig(), ports, ['start'], {}), /name the members to start/)
    assert.match(memberCommand(base, ports, ['start', 'SWE1'], {}), /no launch section/)
  })

  it('says what the host refused, and goes on with the others', () => {
    const config: Config = { ...launchConfig(), members: ['SWE1', 'SWE2'] }
    const refusing = fakePorts({ members: { windows: () => ['home'], start: (_s: string, plan: LaunchPlan) => { if (plan.name === 'SWE1') throw new Error('no space for window') }, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined }, launchers: LAUNCHERS })
    const text = memberCommand(config, refusing, ['start', 'SWE1', 'SWE2'], {})
    assert.match(text, /SWE1: could not start: no space for window/)
    assert.match(text, /SWE2: started/)
  })
})

describe('the tmux host starts a window', () => {
  const plan: LaunchPlan = { name: 'SWE1', dir: '/work/swe1', env: { SCRUM_STATE_DIR: '/state', SCRUM_NAME: 'SWE1' }, argv: ['claude', '-n', 'SWE1', 'You are SWE1; do it'] }

  it('creates the session when it is not there, then the window, with the environment and the command as separate words (no shell)', () => {
    const calls: string[][] = []
    tmuxHost((command, args) => {
      calls.push([command, ...args])
      return { status: args[0] === 'has-session' ? 1 : 0, stdout: '', stderr: '' }
    }).start('team', plan)
    assert.deepEqual(calls, [
      ['tmux', 'has-session', '-t', '=team'],
      ['tmux', 'new-session', '-d', '-s', 'team', '-n', 'home', '-x', '200', '-y', '50', '-c', '/work/swe1'],
      ['tmux', 'new-window', '-d', '-t', '=team', '-n', 'SWE1', '-c', '/work/swe1', 'env', 'SCRUM_STATE_DIR=/state', 'SCRUM_NAME=SWE1', 'claude', '-n', 'SWE1', 'You are SWE1; do it'],
    ])
  })

  it('only adds the window when the session exists, and throws tmux\'s own words when it refuses', () => {
    const calls: string[][] = []
    tmuxHost((command, args) => (calls.push([command, ...args]), { status: 0, stdout: '', stderr: '' })).start('team', plan)
    assert.deepEqual(calls.map((call) => call[1]), ['has-session', 'new-window'])
    const refusing = tmuxHost((_c, args) => ({ status: args[0] === 'new-window' ? 1 : 0, stdout: '', stderr: 'create window failed: index in use' }))
    assert.throws(() => refusing.start('team', plan), /create window failed: index in use/)
  })
})

describe('stopping a member', () => {
  type Stop = { readonly session: string; readonly name: string; readonly how: string }
  const config: Config = { ...base, launch: parseLaunch({ tmuxSession: 'team', members: {}, ignoreWindows: ['home'] }) }
  const live = (name: string, state: SessionSignal['state']): SessionSignal => ({ sessionId: `s-${name}`, name, state, since: '2026-10-08T05:00:00.000Z', updatedAt: '2026-10-08T05:00:00.000Z', isAlive: true, nameSince: '2026-10-08T04:00:00.000Z' })
  const run = (args: readonly string[], flags: Record<string, string | true>, windows: readonly string[], signals: readonly SessionSignal[], stops: Stop[], fail = false) =>
    memberCommand(config, fakePorts({ members: { windows: () => windows, start: () => undefined, stop: (session: string, name: string, how: 'graceful' | 'kill') => { if (fail) throw new Error('no such window'); stops.push({ session, name, how }) }, screen: () => null, say: () => undefined, press: () => undefined }, sessions: { find: () => ({ name: null, pid: null }), signals: () => signals } }), ['stop', ...args], flags)

  it('asks an idle member to exit, and a member with no live session too', () => {
    const stops: Stop[] = []
    const text = run(['SWE1', 'SWE2'], {}, ['home', 'SWE1', 'SWE2'], [live('SWE1', 'idle')], stops)
    assert.match(text, /SWE1: asked to exit/)
    assert.deepEqual(stops, [{ session: 'team', name: 'SWE1', how: 'graceful' }, { session: 'team', name: 'SWE2', how: 'graceful' }])
  })

  it('leaves a busy member, and one waiting at a prompt, alone unless --force, which closes the window', () => {
    const stops: Stop[] = []
    const signals = [live('SWE1', 'busy'), live('SWE2', 'waiting')]
    const refused = run(['SWE1', 'SWE2'], {}, ['SWE1', 'SWE2'], signals, stops)
    assert.match(refused, /SWE1: is busy; not stopped \(--force closes its window\)/)
    assert.match(refused, /SWE2: is waiting at a prompt; not stopped/)
    assert.deepEqual(stops, [])
    assert.match(run(['SWE1'], { force: true }, ['SWE1'], signals, stops), /SWE1: window closed/)
    assert.deepEqual(stops, [{ session: 'team', name: 'SWE1', how: 'kill' }])
  })

  it('says when there is nothing to stop here: not in the configuration, no window, a session that runs elsewhere', () => {
    const stops: Stop[] = []
    const text = run(['Stranger', 'SWE1', 'SWE2'], {}, ['home'], [live('SWE2', 'idle')], stops)
    assert.match(text, /Stranger: not in the configuration/)
    assert.match(text, /SWE1: has no window in the tmux session team\n/)
    assert.match(text, /SWE2: has no window in the tmux session team \(it runs elsewhere, so it is not stopped from here\)/)
    assert.deepEqual(stops, [])
  })

  it('says what the host refused, names nobody, and needs a launch section', () => {
    assert.match(run(['SWE1'], {}, ['SWE1'], [], [], true), /SWE1: could not stop: no such window/)
    assert.match(run([], {}, ['SWE1'], [], []), /name the members to stop/)
    assert.match(memberCommand(base, fakePorts(), ['stop', 'SWE1'], {}), /no launch section/)
  })
})

describe('the tmux host stops a window', () => {
  const listing = '@1 home\n@4 SWE1\n@7 SWE1 notes\n'
  const waits: number[] = []
  /** What tmux says of the panes of a window the harness started for SWE1 (the question that comes before anything is typed into it). */
  const started = '%4\t0\tenv SCRUM_NAME=SWE1 claude'
  const answer = (args: readonly string[]): string => (args[0] === 'list-windows' ? listing : args[0] === 'list-panes' ? started : '')
  const host = (calls: string[][], status = 0) => tmuxHost((command, args) => (calls.push([command, ...args]), { status, stdout: answer(args), stderr: 'tmux refused' }), (milliseconds) => void waits.push(milliseconds))

  it('finds the window by its exact name and types /exit into it, or closes it by its id', () => {
    const graceful: string[][] = []
    host(graceful).stop('team', 'SWE1', 'graceful')
    assert.deepEqual(graceful.slice(-2), [['tmux', 'send-keys', '-t', '%4', '-l', '/exit'], ['tmux', 'send-keys', '-t', '%4', 'Enter']])
    assert.deepEqual(waits, [1000])
    const kill: string[][] = []
    host(kill).stop('team', 'SWE1', 'kill')
    assert.deepEqual(kill.at(-1), ['tmux', 'kill-window', '-t', '@4'])
  })

  it('throws when there is no such window (or no session), and tmux\'s own words when it refuses', () => {
    assert.throws(() => host([]).stop('team', 'SWE9', 'graceful'), /no window named SWE9 in the tmux session team/)
    assert.throws(() => host([], 1).stop('team', 'SWE1', 'graceful'), /no window named SWE1/)
    const refusing = tmuxHost((_c, args) => ({ status: args[0] === 'send-keys' ? 1 : 0, stdout: answer(args), stderr: 'tmux refused' }), () => undefined)
    assert.throws(() => refusing.stop('team', 'SWE1', 'graceful'), /tmux refused/)
  })
})

describe('the tmux host shows a window and presses a key in it', () => {
  const listing = '@1 home\n@4 CodexA\n'
  const calls: string[][] = []
  const host = (screen = 'one\n\ntwo\n') =>
    tmuxHost((command, args) => (calls.push([command, ...args]), { status: 0, stdout: args[0] === 'list-windows' ? listing : args[0] === 'capture-pane' ? screen : args[0] === 'list-panes' ? '%4\t0\tenv SCRUM_NAME=CodexA codex' : '', stderr: '' }))

  it('captures the screen of the member\'s pane in the window', () => {
    calls.length = 0
    assert.equal(host().screen('team', 'CodexA'), 'one\n\ntwo\n')
    assert.deepEqual(calls.at(-1), ['tmux', 'capture-pane', '-p', '-t', '%4'])
  })

  it('has no screen for a window that is not there, or when tmux refuses', () => {
    assert.equal(host().screen('team', 'Nobody'), null)
    assert.equal(tmuxHost(() => ({ status: 1, stdout: '', stderr: '' })).screen('team', 'CodexA'), null)
  })

  it('presses a key in the window, and throws when there is no such window', () => {
    calls.length = 0
    host().press('team', 'CodexA', 'Enter')
    assert.deepEqual(calls.at(-1), ['tmux', 'send-keys', '-t', '%4', 'Enter'])
    assert.throws(() => host().press('team', 'Nobody', 'Enter'), /no window named Nobody/)
  })
})
