import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeCodeLauncher } from '../src/adapters/claude-code/launch.ts'
import { codexLauncher } from '../src/adapters/codex/launch.ts'
import { runRuntime } from '../src/agency-runtime/handle.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { memberCommand } from '../src/members/command.ts'
import { recordMemberSource } from '../src/members/funding.ts'
import { autoMove } from '../src/members/move.ts'
import type { FundingSource, LaunchPlan, MemberHost, Ports } from '../src/ports/index.ts'
import { paths, type Paths } from '../src/store.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { saveTicketSessions } from '../src/tickets/sessions.ts'
import { startTicket } from '../src/tickets/start.ts'
import { LEAVES_THE_COPY } from '../src/view/commands.ts'
import { VIEW_FILES } from '../src/view/files.ts'
import { locateView } from '../src/view/location.ts'
import { withCopyFirst } from '../src/view/members.ts'
import { publishAfter, publishView, type Published } from '../src/view/publish.ts'
import { readCopy } from '../src/view/read.ts'
import { addStarting, readStarting, removeStarting } from '../src/view/starting.ts'
import { fakePorts, fakeWorktrees } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const ME = process.getuid?.() ?? 0
const LAUNCHERS = { 'claude-code': claudeCodeLauncher, codex: codexLauncher }

type Machine = { readonly top: string; readonly p: Paths; readonly viewDir: string; readonly config: Config; readonly raw: Readonly<Record<string, unknown>> }

/** The state folder of the team `loom` with its configuration, and (unless `hasMarker` is false) the marker that says its calls are judged from a copy. */
function machine(extra: (top: string) => Readonly<Record<string, unknown>> = () => ({}), hasMarker = true): Machine {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-publish-')))
  const [stateRoot, viewRoot, work] = ['state', 'view', 'work'].map((name) => join(top, name)) as [string, string, string]
  const [stateDir, viewDir] = [join(stateRoot, 'loom'), join(viewRoot, 'loom')]
  for (const folder of [stateRoot, stateDir, viewRoot, work]) mkdirSync(folder)
  const ticket = { worktrees: join(top, 'tickets'), repos: { 'example-org/app': work }, agent: 'AppWorker', branchPrefix: 'ticket/', daemonLogins: [], maxSessions: 2, handoffLabel: 'merge-ready', requiredChecks: ['pr-result'] }
  const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir: work }, Alice: { dir: work } }, mcp: { command: '/bin/agency', org: 'acme', team: 'app' }, ticket }
  const raw = { ...base, techlead: 'Lead', members: ['Alice'], launch, ...extra(work) }
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify(raw))
  const marker = join(top, 'view.json')
  if (hasMarker) writeFileSync(marker, JSON.stringify({ stateRoot, viewRoot }), { mode: 0o644 })
  const p = { ...paths(stateDir), viewMarker: { path: marker, owners: [ME] } }
  return { top, p, viewDir, config: parseConfig(raw) as Config, raw }
}

const publish = (m: Machine, ports: Ports = fakePorts()): Published => publishView({ p: m.p, ports, now: NOW })

const reasonOf = (done: Published): string => (done.kind === 'failed' ? done.reason : done.kind)

/** Whether the copy that is there now names the session: as a member, the lead, or a ticket session. */
function isInCopy(m: Machine, name: string): boolean {
  const read = readCopy(m.viewDir, ME, () => null)
  assert.ok('copy' in read, JSON.stringify(read))
  const { config, ticketSessions } = read.copy
  return config.techlead === name || config.members.includes(name) || ticketSessions.some((one) => one.name === name)
}

const textsOf = (m: Machine): readonly string[] => Object.values(VIEW_FILES).map(({ file }) => readFileSync(join(m.viewDir, file), 'utf8'))

const hostOf = (start: MemberHost['start'], over: Partial<MemberHost> = {}): MemberHost => ({ windows: () => ['home'], start, stop: () => undefined, screen: () => null, say: () => undefined, press: () => undefined, ...over })

/** A host that is wrapped as the wiring wraps it, and writes down for each window whether the copy named its session at that moment. */
function watchedHost(m: Machine, ports: () => Ports, over: Partial<MemberHost> = {}) {
  const opened: { name: string; isNamed: boolean }[] = []
  const host = hostOf((_session, plan) => {
    const name = plan.env.SCRUM_NAME ?? ''
    opened.push({ name, isNamed: isInCopy(m, name) })
  }, over)
  return { opened, members: withCopyFirst(host, () => publish(m, ports())) }
}

function ticketWorld(m: Machine, members: (ports: () => Ports) => MemberHost) {
  const made = new Set<string>()
  const ports: Ports = fakePorts({
    launchers: LAUNCHERS,
    members: members(() => ports),
    tickets: { baseCommitOf: () => 'a'.repeat(40), read: () => ({ title: 'Speed up the list', body: 'It is slow.', isOpen: true, authorAssociation: 'OWNER', comments: [], defaultBranch: 'main' }), pullRequestOf: () => 'none' },
    worktrees: fakeWorktrees({ add: (request) => { mkdirSync(request.dir, { recursive: true }); made.add(request.dir) }, state: (dir) => (made.has(dir) ? 'clean' : null) }),
  })
  let time = NOW.getTime()
  const signal = { sessionId: 'app-42', name: 'app-42', state: 'idle' as const, since: NOW.toISOString(), updatedAt: new Date(NOW.getTime() + 86_400_000).toISOString(), isAlive: true, nameSince: null }
  const deps: TicketDeps = { startFailuresPath: m.p.startFailures, paths: m.p, now: () => new Date(time), sleep: (milliseconds) => void (time += milliseconds), signals: () => [signal], machine: 'here' }
  return { start: () => startTicket(m.config, ports, deps, 'app#42', false) }
}

describe('a machine that judges from no copy', () => {
  it('writes none, keeps no list of starting sessions, and opens windows as before', () => {
    const m = machine(() => ({}), false)
    assert.deepEqual(publish(m), { kind: 'off' })
    assert.equal(addStarting(m.p, { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'b', base: 'main', worktree: '/w', startedAt: NOW.toISOString() }), null)
    const opened: string[] = []
    withCopyFirst(hostOf((_s, plan) => void opened.push(plan.name)), () => publish(m)).start('team', { name: 'Stranger', dir: m.top, env: {}, argv: [] })
    assert.deepEqual(opened, ['Stranger'])
    assert.deepEqual([readdirSync(join(m.top, 'view')), existsSync(m.p.ticketStarting)], [[], false])
  })
})

describe('writing the copy', () => {
  const teamAt = (m: Machine, dir: string): Machine => ({ ...m, p: { ...paths(dir), viewMarker: m.p.viewMarker } })

  it('writes both files into the folder of the team, which it makes for the group to read', () => {
    const m = machine()
    const done = publish(m)
    assert.ok(done.kind === 'published', reasonOf(done))
    assert.deepEqual(readdirSync(m.viewDir).toSorted(), Object.values(VIEW_FILES).map(({ file }) => file).toSorted())
    assert.equal(statSync(m.viewDir).mode & 0o7777, 0o2750)
    assert.deepEqual(['Lead', 'Alice', 'app-42', 'Stranger'].map(done.isNamed), [true, true, false, false])
    const seal = join(m.top, 'state', 'seal')
    mkdirSync(seal)
    writeFileSync(join(seal, 'config.json'), JSON.stringify(m.raw))
    assert.equal(publish(teamAt(m, seal)).kind, 'published')
    assert.deepEqual(readdirSync(join(m.top, 'view')).toSorted(), ['loom', 'seal'])
  })

  it('writes none for a state folder outside the folder of the states, and fails for one there that is no folder of a team', () => {
    const m = machine()
    assert.deepEqual(publish(teamAt(m, join(m.top, 'work'))), { kind: 'off' })
    assert.deepEqual(publish(teamAt(m, m.top)), { kind: 'off' })
    for (const dir of [join(m.top, 'state'), join(m.p.dir, 'inner'), join(m.top, 'state', 'Loom_1')]) {
      assert.match(reasonOf(publish(teamAt(m, dir))), /is not the folder of a team directly under/, dir)
    }
    assert.deepEqual(readdirSync(join(m.top, 'view')), [])
  })

  it('gives the folder of the team its mode when an earlier writing left it without', () => {
    const m = machine()
    mkdirSync(m.viewDir, { mode: 0o700 })
    assert.equal(publish(m).kind, 'published')
    assert.equal(statSync(m.viewDir).mode & 0o7777, 0o2750)
  })

  it('takes a team for one inside also through a link, when the state folders cannot be looked into', () => {
    const m = machine()
    const linked = join(m.top, 'link')
    symlinkSync(m.top, linked)
    const inside = { viewDir: m.viewDir }
    chmodSync(join(m.top, 'state'), 0o000)
    try {
      assert.deepEqual(locateView(m.p.viewMarker, join(linked, 'state', 'loom')), inside)
      writeFileSync(m.p.viewMarker.path, JSON.stringify({ stateRoot: join(linked, 'state'), viewRoot: join(m.top, 'view') }))
      assert.deepEqual(locateView(m.p.viewMarker, m.p.dir), inside)
      assert.deepEqual(locateView(m.p.viewMarker, join(linked, 'state', 'loom')), inside)
    } finally {
      chmodSync(join(m.top, 'state'), 0o700)
    }
  })

  it('takes no link straight to the folder of a team for one outside, when the state folders cannot be looked into', () => {
    const m = machine()
    const straight = join(m.top, 'straight')
    symlinkSync(m.p.dir, straight)
    chmodSync(join(m.top, 'state'), 0o000)
    try {
      assert.match(JSON.stringify(locateView(m.p.viewMarker, straight)), /cannot be told/)
    } finally {
      chmodSync(join(m.top, 'state'), 0o700)
    }
  })

  it('takes a team for one inside however the path is written', { skip: process.platform !== 'darwin' && 'another case, form of an accent or way to a volume names the same folder on macOS' }, () => {
    const m = machine()
    const inside = { viewDir: m.viewDir }
    const volume = (path: string): string => join('/System/Volumes/Data', path)
    const markerOf = (stateRoot: string): void => writeFileSync(m.p.viewMarker.path, JSON.stringify({ stateRoot, viewRoot: join(m.top, 'view') }))
    assert.deepEqual(locateView(m.p.viewMarker, join(m.top, 'STATE', 'loom')), inside, 'another case')
    assert.deepEqual(locateView(m.p.viewMarker, volume(m.p.dir)), inside, 'the volume in front of the state folder')
    markerOf(join(m.top, 'STATE'))
    assert.deepEqual(locateView(m.p.viewMarker, m.p.dir), inside, 'another case in the marker')
    markerOf(volume(join(m.top, 'state')))
    assert.deepEqual(locateView(m.p.viewMarker, m.p.dir), inside, 'the volume in front in the marker')
    // One accented letter, and the letter with the accent after it.
    const [composed, split] = [join(m.top, 'caf\u00e9'), join(m.top, 'cafe\u0301')]
    mkdirSync(join(composed, 'loom'), { recursive: true })
    markerOf(composed)
    assert.deepEqual(locateView(m.p.viewMarker, join(split, 'loom')), inside, 'another form of an accent')
    const short = mkdtempSync('/tmp/scrum-locate-')
    try {
      mkdirSync(join(short, 'loom'))
      markerOf(short)
      assert.deepEqual(locateView(m.p.viewMarker, join(realpathSync(short), 'loom')), inside, '/tmp and /private/tmp')
    } finally {
      rmSync(short, { recursive: true })
    }
  })

  it('takes the session that was started later, where the record and the list of starting ones hold one name', () => {
    const m = machine()
    mkdirSync(join(m.p.dir, 'cache'), { recursive: true })
    const session = (worktree: string, minutes: number) => ({ name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'b', base: 'main', worktree, startedAt: new Date(NOW.getTime() + minutes * 60_000).toISOString() })
    const worktrees = (): readonly string[] => {
      assert.equal(publish(m).kind, 'published')
      const read = readCopy(m.viewDir, ME, () => null)
      assert.ok('copy' in read)
      return read.copy.ticketSessions.map((one) => one.worktree)
    }
    saveTicketSessions(m.p.ticketSessions, [session('/old', 0)])
    assert.equal(addStarting(m.p, session('/new', 5)), null)
    assert.deepEqual(worktrees(), ['/new'])
    saveTicketSessions(m.p.ticketSessions, [session('/newest', 10)])
    assert.deepEqual(worktrees(), ['/newest'], 'an entry that a start left behind is older than the record')
  })

  it('fails on a marker that another account could have written, or that says nothing', () => {
    const open = machine()
    chmodSync(open.p.viewMarker.path, 0o666)
    assert.match(reasonOf(publish(open)), /can be written by an account other than root/)
    const empty = machine()
    writeFileSync(empty.p.viewMarker.path, '{}')
    assert.match(reasonOf(publish(empty)), /does not name the folder of the states/)
  })

  it('leaves the copy that is there when a record cannot be read, and never writes it as empty', () => {
    const records: Readonly<Record<string, (p: Paths) => string>> = {
      'the configuration': (p) => join(p.dir, 'config.json'),
      'the board': (p) => p.snapshot,
      'the ticket sessions': (p) => p.ticketSessions,
      'the starting sessions': (p) => p.ticketStarting,
      'the funding folders': (p) => p.fundingDirs,
    }
    for (const [what, pathOf] of Object.entries(records)) {
      const m = machine()
      writeFileSync(join(m.p.dir, 'config.json'), JSON.stringify({ ...m.raw, launch: { ...(m.raw.launch as object), funding: { command: ['/bin/agency'] } } }))
      assert.equal(publish(m).kind, 'published', what)
      const before = textsOf(m)
      mkdirSync(join(m.p.dir, 'cache'), { recursive: true })
      writeFileSync(pathOf(m.p), '{"cut')
      assert.equal(publish(m).kind, 'failed', what)
      assert.deepEqual(textsOf(m), before, what)
    }
  })

  it('leaves the list of starting sessions as it is when it cannot be read, and says why', () => {
    const m = machine()
    mkdirSync(join(m.p.dir, 'cache'), { recursive: true })
    writeFileSync(m.p.ticketStarting, '{"cut')
    const session = { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'b', base: 'main', worktree: '/w', startedAt: NOW.toISOString() }
    for (const change of [() => addStarting(m.p, session), () => removeStarting(m.p, 'app-42')]) assert.match(change() ?? '', /cannot be read/)
    assert.equal(readFileSync(m.p.ticketStarting, 'utf8'), '{"cut')
  })

  it('writes none for a team whose board comes from a module, and says so by the name of the setting', () => {
    const m = machine(() => ({ adapters: { module: '/opt/board.mjs' } }))
    assert.match(reasonOf(publish(m)), /adapters\.module/)
    assert.deepEqual(readdirSync(join(m.top, 'view')), [])
  })
})

describe('opening a window on a machine that judges from a copy', () => {
  it('opens none for a name that the copy does not hold, nor while the copy cannot be written', () => {
    const m = machine()
    const opened: string[] = []
    const members = withCopyFirst(hostOf((_s, plan) => void opened.push(plan.name)), () => publish(m))
    const plan = (name: string): LaunchPlan => ({ name, dir: m.top, env: { SCRUM_NAME: name }, argv: [] })
    assert.throws(() => members.start('team', plan('Stranger')), /does not name: Stranger/)
    assert.throws(() => members.start('team', { ...plan('Alice'), env: {} }), /does not name/)
    rmSync(join(m.top, 'view'), { recursive: true })
    assert.throws(() => members.start('team', plan('Alice')), /cannot be written/)
    assert.deepEqual(opened, [])
  })

  it('names a member that `member start` opens', () => {
    const m = machine()
    const world = watchedHost(m, () => ports)
    const ports: Ports = fakePorts({ launchers: LAUNCHERS, members: world.members })
    assert.match(memberCommand(m.config, ports, ['start', 'Alice']), /Alice: started/)
    assert.deepEqual(world.opened, [{ name: 'Alice', isNamed: true }])
  })

  /** A member that is past its threshold and idle, on a machine that judges from a copy; `stopped` holds those that were asked to exit. */
  function movable(name = 'Alice', extra: Readonly<Record<string, unknown>> = {}) {
    const m = machine()
    const base = m.raw.launch as { readonly members: Readonly<Record<string, unknown>> }
    const launch = { ...base, members: { ...base.members, [name]: base.members.Alice }, funding: { command: ['/bin/agency'], autoMove: true } }
    const raw = { ...m.raw, ...extra, launch }
    writeFileSync(join(m.p.dir, 'config.json'), JSON.stringify(raw))
    const config = parseConfig(raw) as Config
    mkdirSync(join(m.p.dir, 'cache'), { recursive: true })
    recordMemberSource(m.p.memberSources, { name, source: 'one', state: 'ok', at: NOW.toISOString() })
    const asked = new Set<string>()
    const world = watchedHost(m, () => ports, { windows: () => (asked.has(name) ? ['home'] : ['home', name]), stop: (_s, one) => void asked.add(one) })
    const long = new Date(NOW.getTime() - 300_000).toISOString()
    const sources: readonly FundingSource[] = [
      { source: 'one', tool: 'claude', env: {}, overThreshold: true, blocked: false },
      { source: 'two', tool: 'claude', env: { CLAUDE_CONFIG_DIR: '/accounts/two' }, overThreshold: false, blocked: false },
    ]
    const ports: Ports = fakePorts({
      launchers: LAUNCHERS,
      members: world.members,
      sessions: { find: () => ({ name: null, pid: null }), signals: () => [{ sessionId: 'sess-alice-0001', name, state: 'idle', since: long, updatedAt: long, isAlive: true, nameSince: null }] },
      funding: () => ({ state: 'ok', source: 'two', env: { CLAUDE_CONFIG_DIR: '/accounts/two' }, reason: 'one is full' }),
      fundingSources: () => sources,
      hookGapsIn: () => [],
      hasTranscriptIn: () => true,
    })
    const watchdog = { startFailuresPath: m.p.startFailures, paths: m.p, now: () => NOW, sleep: () => undefined, signals: () => ports.sessions.signals(), memberSourcesPath: m.p.memberSources }
    return { m, config, ports, watchdog, opened: world.opened, stopped: asked }
  }

  it('names a member that a move starts again', () => {
    const { config, ports, watchdog, opened } = movable()
    const text = memberCommand(config, ports, ['move'], {}, watchdog)
    assert.deepEqual(opened, [{ name: 'Alice', isNamed: true }], text)
  })

  it('starts a liaison whose notifications are off, by `member start` and by a move', () => {
    const off = { alerts: { enabled: false, liaison: 'Hermes' } }
    // It has no role, so the judgement takes it for a session outside the team, copy or not: what is looked at is that it is started.
    const { config, ports, watchdog, opened, stopped } = movable('Hermes', off)
    const text = memberCommand(config, ports, ['move'], {}, watchdog)
    assert.deepEqual([[...stopped], opened.map((one) => one.name)], [['Hermes'], ['Hermes']], text)
    // And one that is not running: no window of its name, and no live session.
    const fresh = movable('Hermes', off)
    fresh.stopped.add('Hermes')
    const notRunning = { ...fresh.ports, sessions: { ...fresh.ports.sessions, signals: () => [] } }
    assert.match(memberCommand(fresh.config, notRunning, ['start', 'Hermes']), /Hermes: started/)
    assert.deepEqual(fresh.opened.map((one) => one.name), ['Hermes'])
  })

  it('stops no member to move it whose name the copy does not hold', () => {
    const { m, config, ports, watchdog, opened, stopped } = movable()
    const members = withCopyFirst(ports.members, () => ({ kind: 'published', isNamed: () => false }))
    assert.match(memberCommand(config, { ...ports, members }, ['move'], {}, watchdog), /Alice: stays: no session is started that the copy it is judged from does not name: Alice/)
    assert.deepEqual([[...stopped], opened, existsSync(m.p.startFailures)], [[], [], false])
  })

  it('stops no member to move it while the copy cannot be written, by the command or by itself', () => {
    const { m, config, ports, watchdog, opened, stopped } = movable()
    rmSync(join(m.top, 'view'), { recursive: true })
    assert.match(memberCommand(config, ports, ['move'], {}, watchdog), /Alice: stays: no session is started while the copy it is judged from cannot be written/)
    assert.equal(autoMove(config, ports, watchdog), null)
    assert.deepEqual([[...stopped], opened], [[], []])
  })

  it('names a ticket session while it is starting and after, and the list of starting ones is left empty', () => {
    const m = machine()
    const opened: boolean[] = []
    const world = ticketWorld(m, (ports) => {
      const watched = watchedHost(m, ports)
      return { ...watched.members, start: (session, plan) => { watched.members.start(session, plan); opened.push(...watched.opened.map((one) => one.isNamed)) } }
    })
    assert.match(world.start(), /^app-42: started/)
    assert.deepEqual([opened, readStarting(m.p)], [[true], []])
    assert.equal(publish(m).kind, 'published')
    assert.ok(isInCopy(m, 'app-42'))
  })

  it('starts no ticket session while the copy cannot be written, and keeps no entry of it', () => {
    const m = machine()
    const opened: string[] = []
    const world = ticketWorld(m, (ports) => withCopyFirst(hostOf((_s, plan) => void opened.push(plan.name)), () => publish(m, ports())))
    rmSync(join(m.top, 'view'), { recursive: true })
    assert.match(world.start(), /cannot be written/)
    assert.deepEqual([opened, readStarting(m.p)], [[], []])
  })

  it('keeps the entry of a session whose window is open when the record could not take it', () => {
    const m = machine()
    const world = ticketWorld(m, (ports) => withCopyFirst(hostOf(() => writeFileSync(m.p.ticketSessions, '{"cut')), () => publish(m, ports())))
    assert.match(world.start(), /could not start/)
    assert.deepEqual(readStarting(m.p).map((one) => one.name), ['app-42'])
  })
})

describe('the end of a command', () => {
  const errorsOf = (m: Machine): string => (existsSync(m.p.errors) ? readFileSync(m.p.errors, 'utf8') : '')

  it('writes the copy of a team that has one', () => {
    const m = machine()
    publishAfter(m.p, () => fakePorts(), NOW)
    assert.equal(readdirSync(m.viewDir).length, 2, errorsOf(m))
  })

  it('looks at nothing for a team that has none, whatever its state is', () => {
    const m = machine()
    const other = { ...paths(join(m.top, 'work')), viewMarker: m.p.viewMarker }
    writeFileSync(join(other.dir, 'config.json'), '{"cut')
    publishAfter(other, () => assert.fail('no port is to be built'), NOW)
    assert.equal(existsSync(other.errors), false)
  })

  it('logs what keeps it from writing, and throws none of it', () => {
    const unbuilt = machine()
    publishAfter(unbuilt.p, () => { throw new Error('no adapter') }, NOW)
    assert.match(errorsOf(unbuilt), /view: .*no adapter/)
    const unread = machine()
    writeFileSync(join(unread.p.dir, 'config.json'), '{"cut')
    publishAfter(unread.p, () => fakePorts(), NOW)
    assert.match(errorsOf(unread), /view: .*configuration of the team cannot be read/)
  })
})

describe('the commands that write no copy at their end', () => {
  it('are commands of the command line', () => {
    const cli = readFileSync(join(import.meta.dirname, '..', 'src', 'cli.ts'), 'utf8')
    // `help` is what the command line does for a name it does not know.
    const handled = (name: string): boolean => name === 'help' || cli.includes(`command === '${name}'`) || cli.includes(`case '${name}'`)
    assert.deepEqual([...LEAVES_THE_COPY].filter((name) => !handled(name)), [])
  })
})

describe('a call of the runtime', () => {
  function writingsOf(m: Machine, request: Readonly<Record<string, unknown>>, ports: Ports = fakePorts()): number {
    let writings = 0
    const input = JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request })
    const { stdout } = runRuntime(input, { p: m.p, config: m.config, now: NOW, ports, spawnRefresh: () => undefined, spawnUsageIndex: () => undefined, publishView: () => void (writings += 1) })
    assert.doesNotMatch(stdout, /"status":400/, stdout)
    return writings
  }

  it('writes the copy at the end of a call that may change the state, and not at the end of one that reads', () => {
    const m = machine()
    assert.equal(writingsOf(m, { op: 'describe' }), 0)
    assert.equal(writingsOf(m, { op: 'members' }), 0)
    assert.equal(writingsOf(m, { op: 'close', request: 'r-20260101-000000-abcd', from: 'Alice' }), 1)
  })

  it('writes it after a call that reads, when a definition was kept on the way', () => {
    const m = machine()
    const definitions = join(m.p.talk, 'definitions')
    const keeping = fakePorts({ sessions: { find: () => ({ name: null, pid: null }), signals: () => { mkdirSync(definitions, { recursive: true }); writeFileSync(join(definitions, '2.json'), '{}'); return [] } } })
    assert.equal(writingsOf(m, { op: 'members' }, keeping), 1)
  })
})
