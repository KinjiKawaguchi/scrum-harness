import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { githubTicketTree } from '../src/adapters/github/ticket-tree.ts'
import { sameProgramAsTeams } from '../src/adapters/self/teams.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { ParentRead, RemoteHost } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { createEpicTeam, removeTeamConfig, writeTeamConfig } from '../src/tickets/epic-team.ts'
import { epicTeamDir, parseEpics, routeTicket, type EpicsConfig } from '../src/tickets/epics.ts'
import type { TicketDeps } from '../src/tickets/launch.ts'
import { startRouted } from '../src/tickets/route-start.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { world } from './talk-fixture.ts'

const teams = mkdtempSync(join(tmpdir(), 'scrum-epic-teams-'))
const epics: EpicsConfig = { dir: teams, name: 'epic-{number}', orphan: 'here' }
const teamOf = (number: number, repo = 'acme/app'): void => {
  mkdirSync(epicTeamDir(epics, number), { recursive: true })
  writeFileSync(join(epicTeamDir(epics, number), 'config.json'), JSON.stringify({ launch: { ticket: { epic: `${repo}#${number}` } } }))
}
/** A tracker whose tickets have the given parents (`app#2` is under `app#1`), by `repo#number`. */
const treeOf = (parents: Record<string, ParentRead | 'none' | null>) => ({ parentOf: (repo: string, number: number) => (`${repo}#${number}` in parents ? (parents[`${repo}#${number}`] as ParentRead | 'none' | null) : 'none') })
const ref = { repo: 'app', number: 42 }

/** A machine whose scheduler is not asked: the tests of the team's configuration need none. */
const noSchedule = (): null => null
const NO_KEYS = { make: (): string => { throw new Error('no key is made here') }, remove: () => null }

describe('the epics section', () => {
  it('takes where the teams are and how they are named, with tickets that have no parent staying with the team that was asked', () => {
    assert.deepEqual(parseEpics({ dir: '/work/teams', name: 'epic-{number}' }), { dir: '/work/teams', name: 'epic-{number}', orphan: 'here' })
    assert.equal(parseEpics({ dir: '/work/teams', name: 'e{number}', orphan: 'refuse' })?.orphan, 'refuse')
    const bad: readonly unknown[] = [null, [], {}, { dir: 'teams', name: 'epic-{number}' }, { dir: '/t', name: 'epic' }, { dir: '/t', name: '{number}{number}' }, { dir: '/t', name: '../{number}' }, { dir: '/t', name: 'a/{number}' }, { dir: '/t', name: 'e-{number}', orphan: 'x' }, { dir: '/t', name: 'e-{number}', extra: 1 }]
    for (const one of bad) assert.equal(parseEpics(one), null, JSON.stringify(one))
  })

  it('is read with the ticket section, and a wrong one turns the section off', () => {
    const valid = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker' }
    assert.equal(parseTicket({ ...valid, epics: { dir: '/t', name: 'epic-{number}' } })?.epics?.name, 'epic-{number}')
    assert.equal(parseTicket({ ...valid, epics: { dir: 't' } }), null)
  })
})

describe('the team a ticket is started by', () => {
  it('is the team of its parent Epic, or of the nearest ancestor that has a team', () => {
    teamOf(808)
    teamOf(900)
    const direct = fakePorts({ ticketTree: treeOf({ 'acme/app#42': { repo: 'acme/app', number: 808 } }) })
    assert.deepEqual(routeTicket(direct, epics, ref, 'acme/app'), { where: 'there', stateDir: join(teams, 'epic-808'), epic: 'acme/app#808' })
    const deep = fakePorts({ ticketTree: treeOf({ 'acme/app#42': { repo: 'acme/app', number: 41 }, 'acme/app#41': { repo: 'acme/app', number: 900 } }) })
    assert.deepEqual(routeTicket(deep, epics, ref, 'acme/app'), { where: 'there', stateDir: join(teams, 'epic-900'), epic: 'acme/app#900' })
  })

  it('stays with the team that was asked when it has no parent, or is refused when the section says so', () => {
    const none = fakePorts({ ticketTree: treeOf({}) })
    assert.deepEqual(routeTicket(none, epics, ref, 'acme/app'), { where: 'here' })
    assert.match((routeTicket(none, { ...epics, orphan: 'refuse' }, ref, 'acme/app') as { problem: string }).problem, /no parent Epic/)
  })

  it('is refused when the parent is an issue of another repository than the Epic the team was made for, or when the team records none', () => {
    teamOf(808)
    const other = fakePorts({ ticketTree: treeOf({ 'acme/app#42': { repo: 'acme/other', number: 808 } }) })
    const refused = routeTicket(other, epics, ref, 'acme/app') as { problem: string }
    assert.match(refused.problem, /the team in .*epic-808 is the team of acme\/app#808, and the parent of the ticket is acme\/other#808/)
    mkdirSync(epicTeamDir(epics, 812), { recursive: true })
    writeFileSync(join(epicTeamDir(epics, 812), 'config.json'), '{}')
    const unrecorded = fakePorts({ ticketTree: treeOf({ 'acme/app#42': { repo: 'acme/app', number: 812 } }) })
    assert.match((routeTicket(unrecorded, epics, ref, 'acme/app') as { problem: string }).problem, /not recorded as the team of any Epic/)
    const sameDifferentCase = fakePorts({ ticketTree: treeOf({ 'acme/app#42': { repo: 'Acme/App', number: 808 } }) })
    assert.equal('where' in routeTicket(sameDifferentCase, epics, ref, 'acme/app'), true, 'a repository is named without regard to case')
  })

  it('is refused, not given to the team asked, when it has a parent and no ancestor has a team', () => {
    const lonely = fakePorts({ ticketTree: treeOf({ 'acme/app#42': { repo: 'acme/app', number: 777 } }) })
    const route = routeTicket(lonely, epics, ref, 'acme/app') as { problem: string }
    assert.match(route.problem, /its parent acme\/app#777 has no team/)
    assert.match(route.problem, /scrum epic-team create/)
  })

  it('is refused when the parent cannot be read, and looks up five levels at most', () => {
    assert.match((routeTicket(fakePorts({ ticketTree: treeOf({ 'acme/app#42': null }) }), epics, ref, 'acme/app') as { problem: string }).problem, /parent could not be read/)
    let asked = 0
    const endless = fakePorts({ ticketTree: { parentOf: (_repo, number) => { asked += 1; return { repo: 'acme/app', number: number + 1000 } } } })
    assert.match((routeTicket(endless, epics, ref, 'acme/app') as { problem: string }).problem, /has no team/)
    assert.equal(asked, 5)
  })
})

const ticket = { worktrees: join(teams, 'wt'), repos: { 'example-org/app': join(teams, 'app') }, agent: 'AppWorker', epics }
const launch = { tmuxSession: 'team', defaults: { model: 'model-a' }, members: {}, ticket }
const router = parseConfig({ ...base, techlead: 'Lead', members: [], launch }) as Config
const deps = (extra: Partial<TicketDeps> = {}): TicketDeps => ({ startFailuresPath: paths(teams).startFailures, paths: paths(teams), now: () => NOW, sleep: () => undefined, signals: () => [], machine: 'box', ...extra })

describe('scrum ticket start with a team for each Epic', () => {
  it('asks the team of the parent Epic to run the same command, marked as asked for, and says what it answered', () => {
    teamOf(808, 'example-org/app')
    const calls: { stateDir: string; argv: readonly string[] }[] = []
    const ports = fakePorts({
      ticketTree: treeOf({ 'example-org/app#42': { repo: 'example-org/app', number: 808 } }),
      teams: { run: (stateDir, argv) => { calls.push({ stateDir, argv }); return { isOk: true, output: 'app-42: would start in /work/app-42' } } },
    })
    const said = startRouted(router, ports, deps(), 'app#42', true)
    assert.deepEqual(calls, [{ stateDir: join(teams, 'epic-808'), argv: ['ticket', 'start', 'app#42', '--dry-run', '--routed'] }])
    assert.equal(said, 'app-42: asked the team of example-org/app#808; it says:\napp-42: would start in /work/app-42')
  })

  it('says why when the team could not be asked, and starts nothing', () => {
    teamOf(808, 'example-org/app')
    const ports = fakePorts({ ticketTree: treeOf({ 'example-org/app#42': { repo: 'example-org/app', number: 808 } }), teams: { run: () => ({ isOk: false, output: 'exit 1: no such team' }) } })
    assert.match(startRouted(router, ports, deps(), 'app#42', false), /^app-42: not started: the team of example-org\/app#808 could not be asked: exit 1: no such team$/)
  })

  it('is started by the team that was asked when it has no parent, and when the run was asked for by another team', () => {
    const noParent = fakePorts({ ticketTree: treeOf({}), teams: { run: () => { throw new Error('no other team is asked') } } })
    assert.match(startRouted(router, noParent, deps(), 'app#42', false), /^app-42: not started: app#42 could not be read$/)
    const asked = fakePorts({ ticketTree: { parentOf: () => { throw new Error('a run that was asked for looks at no tree') } }, teams: { run: () => { throw new Error('and asks no team') } } })
    assert.match(startRouted(router, asked, deps({ isRouted: true }), 'app#42', false), /could not be read/)
  })

  it('is started as it always was by a team with no epics section', () => {
    const plain = parseConfig({ ...base, techlead: 'Lead', members: [], launch: { ...launch, ticket: { ...ticket, epics: undefined } } }) as Config
    const ports = fakePorts({ ticketTree: { parentOf: () => { throw new Error('no tree is read') } } })
    assert.match(startRouted(plain, ports, deps(), 'app#42', false), /could not be read/)
  })
})

describe('the tree and the teams of this machine', () => {
  const gh = (answer: () => string) => githubTicketTree(() => answer())

  it('reads the parent from the sub-issues endpoint, and takes the tracker\'s "no parent" for none and any other failure for unread', () => {
    assert.deepEqual(gh(() => 'https://api.github.com/repos/acme/app\t808\n').parentOf('acme/app', 42), { repo: 'acme/app', number: 808 })
    const failure = (stderr: string) => () => { throw Object.assign(new Error('Command failed'), { stderr }) }
    assert.equal(gh(failure('gh: No parent issue found (HTTP 404)')).parentOf('acme/app', 42), 'none')
    assert.equal(gh(failure('gh: Not Found (HTTP 404)')).parentOf('acme/app', 42), null)
    assert.equal(gh(failure('gh: HTTP 502')).parentOf('acme/app', 42), null)
    for (const odd of ['', 'x\ty', 'https://api.github.com/repos/acme/app\t0', 'https://api.github.com/repos/acme/app\t8x']) assert.equal(gh(() => odd).parentOf('acme/app', 42), null, odd)
  })

  it('runs this program as the other team: its state directory in the environment, the arguments as they are, and the reason when it fails', () => {
    const seen: { argv: readonly string[]; dir: string | undefined }[] = []
    const host = sameProgramAsTeams((argv, env) => { seen.push({ argv, dir: env.SCRUM_STATE_DIR }); return { status: 0, stdout: 'ok\n', stderr: 'noise' } })
    assert.deepEqual(host.run('/teams/epic-808', ['ticket', 'start', 'app#42']), { isOk: true, output: 'ok' })
    assert.deepEqual(seen, [{ argv: ['ticket', 'start', 'app#42'], dir: '/teams/epic-808' }])
    assert.deepEqual(sameProgramAsTeams(() => ({ status: 1, stdout: 'a', stderr: 'b' })).run('/t', ['x']), { isOk: false, output: 'ab' })
    assert.equal(sameProgramAsTeams(() => ({ status: null, stdout: '', stderr: 'timed out' })).run('/t', ['x']).isOk, false)
  })
})

const noRemote: RemoteHost = { run: () => { throw new Error('no other machine is asked') } }

describe('scrum epic-team create', () => {
  const state = (agents: readonly (readonly [string, string])[], units: readonly string[]) => {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-epic-state-')))
    writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, units: units.map((id) => ({ id, label: id })), agents: agents.map(([id, unit]) => ({ id, label: id, unit })) }))
    const template = JSON.stringify({
      ...base, techlead: 'Lead', members: [],
      runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: '{team}' } },
      launch: { tmuxSession: 'team', defaults: {}, members: {}, mcp: { command: '/bin/agency', org: 'acme', team: '{team}' }, ticket: { ...ticket, agent: '{worker}', epics: undefined } },
    })
    return { p, template }
  }
  const epicsIn = (): EpicsConfig => ({ dir: mkdtempSync(join(tmpdir(), 'scrum-epic-new-')), name: 'epic-{number}', orphan: 'here' })

  it('makes the state directory and the configuration, with the team, the unit and the worker named for the Epic', () => {
    const { p, template } = state([['epic808worker', 'epic-808']], ['epic-808'])
    const own = epicsIn()
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    const written = JSON.parse(readFileSync(join(own.dir, 'epic-808', 'config.json'), 'utf8')) as { runtime: { talk: { team: string } }; launch: { mcp: { team: string }; ticket: { agent: string } } }
    assert.deepEqual([written.runtime.talk.team, written.launch.mcp.team, written.launch.ticket.agent], ['epic-808', 'epic-808', 'Epic808Worker'])
    assert.equal((written.launch.ticket as { epic?: string }).epic, 'example-org/app#808', 'the team records the Epic it was made for, with the full name of the repository')
    assert.equal(createEpicTeam({ epics: epicsIn(), template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app', 'other/app'] }, 'app#808').isOk, false, 'a repository name two repositories share is not told apart')
    assert.match(createEpicTeam({ epics: epicsIn(), template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'other#808').text, /not of a repository of this team/)
    assert.equal(parseTicket({ worktrees: '/w', repos: { app: '/a' }, agent: 'W', epic: 'acme/app#808' })?.epic, 'acme/app#808')
    for (const bad of ['app#808', 'acme/app', 'acme/app#0', 7]) assert.equal(parseTicket({ worktrees: '/w', repos: { app: '/a' }, agent: 'W', epic: bad }), null, String(bad))
    assert.match(createEpicTeam({ epics: own, template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808').text, /exists already/)
  })

  it('makes the worker an option of the Assigned to field before anything else, and says so only when it was added', () => {
    const { p, template } = state([['epic808worker', 'epic-808']], ['epic-808'])
    const asked: string[] = []
    const base = { template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }
    const own = epicsIn()
    const made = createEpicTeam({ ...base, epics: own, addAssigneeOption: (name) => (asked.push(name), existsSync(join(own.dir, 'epic-808')) ? 'exists' : 'added') }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    assert.deepEqual(asked, ['Epic808Worker'])
    assert.match(made.text, /Epic808Worker is now an option of Assigned to/)
    const there = createEpicTeam({ ...base, epics: epicsIn(), addAssigneeOption: () => 'exists' }, 'app#808')
    assert.doesNotMatch(there.text, /option of Assigned to/)
  })

  it('makes no team when the worker could not be made an option, and says that the board cannot when it has no way to', () => {
    const { p, template } = state([['epic808worker', 'epic-808']], ['epic-808'])
    const base = { template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }
    const own = epicsIn()
    const refused = createEpicTeam({ ...base, epics: own, addAssigneeOption: () => { throw new Error('gh failed') } }, 'app#808')
    assert.equal(refused.isOk, false)
    assert.match(refused.text, /Epic808Worker could not be made an option of the Assigned to field: gh failed/)
    assert.equal(existsSync(join(own.dir, 'epic-808')), false)
    const without = createEpicTeam({ ...base, epics: epicsIn() }, 'app#808')
    assert.equal(without.isOk, true, without.text)
    assert.match(without.text, /cannot add Epic808Worker to the options of Assigned to from here: add it before the team starts a ticket/)
  })

  it('stops when the org has not the unit or the worker, and writes what to add, in the form org-apply takes, without making the team', () => {
    const { p, template } = state([['lead', 'app']], ['app'])
    const own = epicsIn()
    const stopped = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'], parentUnit: 'app' }, 'app#808')
    assert.equal(stopped.isOk, false)
    assert.match(stopped.text, /has not the unit epic-808 and the agent Epic808Worker/)
    assert.deepEqual(JSON.parse(readFileSync(join(own.dir, 'epic-808.org-apply.json'), 'utf8')), {
      units: [{ id: 'epic-808', label: 'Epic 808', parent: 'app', head: 'epic808worker' }],
      agents: [{ id: 'epic808worker', label: 'Epic808Worker', unit: 'epic-808' }],
    })
    assert.equal(existsSync(join(own.dir, 'epic-808')), false)
  })

  it('asks only for the worker when the unit is there, and refuses what it cannot check: no definition, a template that is not a configuration', () => {
    const unitOnly = state([['lead', 'app']], ['app', 'epic-809'])
    const own = epicsIn()
    assert.equal(createEpicTeam({ epics: own, template: unitOnly.template, talkDir: unitOnly.p.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#809').isOk, false)
    assert.deepEqual(JSON.parse(readFileSync(join(own.dir, 'epic-809.org-apply.json'), 'utf8')), { agents: [{ id: 'epic809worker', label: 'Epic809Worker', unit: 'epic-809' }] })
    const empty = paths(mkdtempSync(join(tmpdir(), 'scrum-epic-none-')))
    assert.match(createEpicTeam({ epics: epicsIn(), template: unitOnly.template, talkDir: empty.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#810').text, /org definition cannot be read/)
    assert.match(createEpicTeam({ epics: epicsIn(), template: 'nope', talkDir: empty.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#810').text, /not JSON/)
    assert.match(createEpicTeam({ epics: epicsIn(), template: '{}', talkDir: empty.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#810').text, /not valid/)
    assert.match(createEpicTeam({ epics: epicsIn(), template: unitOnly.template, talkDir: empty.talk, remote: noRemote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'nope').text, /not an Epic/)
  })
})

describe('scrum epic-team create, on every machine the template reaches', () => {
  const machines = { mac: { hostname: 'box' }, rack: { ssh: 'rack-host', command: ['env', 'SCRUM_STATE_DIR=/srv/teams/{team}', '/srv/scrum'] }, shed: { ssh: 'shed-host' } }
  const setup = (agents: readonly (readonly [string, string])[] = [['epic808worker', 'epic-808']], units: readonly string[] = ['epic-808']) => {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-epic-multi-')))
    writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, units: units.map((id) => ({ id, label: id })), agents: agents.map(([id, unit]) => ({ id, label: id, unit })) }))
    const template = JSON.stringify({
      ...base, techlead: 'Lead', members: [],
      runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: '{team}' } },
      launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { ...ticket, agent: '{worker}', epics: undefined, machines } },
    })
    const own = { dir: mkdtempSync(join(tmpdir(), 'scrum-epic-multi-teams-')), name: 'epic-{number}', orphan: 'here' as const }
    return { p, template, own }
  }
  const hostOf = (answer: (destination: string, command: readonly string[]) => boolean) => {
    const calls: { destination: string; command: readonly string[]; input: string | undefined }[] = []
    const remote: RemoteHost = { run: (destination, command, input) => { calls.push({ destination, command, input }); return answer(destination, command) ? { isOk: true, output: 'ok' } : { isOk: false, output: `${destination} refused` } } }
    return { calls, remote }
  }

  it('makes the same configuration on each machine with an ssh, with the command that team runs there and the configuration on its standard input, and here last', () => {
    const { p, template, own } = setup()
    const host = hostOf(() => true)
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    assert.match(made.text, /: .*epic-808 and on rack, shed \(/)
    assert.deepEqual(host.calls.map((call) => [call.destination, call.command]), [
      ['rack-host', ['env', 'SCRUM_STATE_DIR=/srv/teams/epic-808', '/srv/scrum', 'epic-team', 'write']],
      ['shed-host', ['scrum', 'epic-team', 'write']],
      ['rack-host', ['env', 'SCRUM_STATE_DIR=/srv/teams/epic-808', '/srv/scrum', 'schedule', 'install', '--name', 'epic-808']],
      ['shed-host', ['scrum', 'schedule', 'install', '--name', 'epic-808']],
    ])
    const here = readFileSync(join(own.dir, 'epic-808', 'config.json'), 'utf8')
    assert.deepEqual(host.calls.map((call) => call.input), [here, here, undefined, undefined])
  })

  it('installs the refresh and alerts schedule of the team on this machine too, once the team is made', () => {
    const { p, template, own } = setup()
    const asked: string[] = []
    const schedule = (action: string, stateDir: string, team: string): null => (asked.push(`${action} ${stateDir === join(own.dir, 'epic-808') ? 'here' : stateDir} ${team} ${existsSync(join(stateDir, 'config.json'))}`), null)
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: hostOf(() => true).remote, localMachine: 'box', keys: NO_KEYS, schedule, repos: ['example-org/app'] }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    assert.deepEqual(asked, ['install here epic-808 true'], 'its configuration is there when the schedule is put in')
    assert.doesNotMatch(made.text, /schedule could not be installed/)
  })

  it('makes the team and says which machine could not be scheduled, why, and the command to run there', () => {
    const { p, template, own } = setup()
    const host = hostOf((destination, command) => !(destination === 'shed-host' && command.includes('schedule')))
    const here = (): string => 'gh was not found in PATH; install the GitHub CLI first'
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', keys: NO_KEYS, schedule: here, repos: ['example-org/app'] }, 'app#808')
    assert.equal(made.isOk, true, 'a team that is made stays made')
    assert.match(made.text, /the refresh and alerts schedule could not be installed on .*shed: shed-host refused \(run: ssh shed-host scrum schedule install --name epic-808\)/)
    assert.match(made.text, /mac: gh was not found in PATH; install the GitHub CLI first \(run: SCRUM_STATE_DIR=.*epic-808 scrum schedule install --name epic-808\)/)
    assert.equal(existsSync(join(own.dir, 'epic-808', 'config.json')), true)
  })

  it('takes the schedule away before the team\'s folder, and says when it could not', () => {
    const { p, template, own } = setup()
    createEpicTeam({ epics: own, template, talkDir: p.talk, remote: hostOf(() => true).remote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808')
    const dir = join(own.dir, 'epic-808')
    const seen: string[] = []
    const gone = removeTeamConfig(dir, NO_KEYS, undefined, (action, stateDir, team) => (seen.push(`${action} ${team} ${existsSync(join(stateDir, 'config.json'))}`), null))
    assert.equal(gone.isOk, true)
    assert.deepEqual(seen, ['uninstall epic-808 true'], 'the configuration is still there when the schedule is taken away')
    assert.equal(existsSync(dir), false)
    const again = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: hostOf(() => true).remote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808')
    assert.equal(again.isOk, true, again.text)
    const left = removeTeamConfig(dir, NO_KEYS, undefined, () => 'launchctl refused')
    assert.equal(left.isOk, true)
    assert.match(left.text, /its schedule could not be taken away .*: launchctl refused/)
  })

  it('makes it nowhere, and takes away what it made, when one machine cannot have it', () => {
    const { p, template, own } = setup()
    const host = hostOf((destination, command) => destination !== 'shed-host' || command.includes('remove'))
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808')
    assert.equal(made.isOk, false)
    assert.match(made.text, /not made: it could not be made on shed \(shed-host\): shed-host refused; nothing was made$/)
    assert.deepEqual(host.calls.map((call) => `${call.destination} ${call.command.at(-1)}`), ['rack-host write', 'shed-host write', 'rack-host remove'])
    assert.equal(existsSync(join(own.dir, 'epic-808')), false)
  })

  it('says which machine kept the team when it could not take it away', () => {
    const { p, template, own } = setup()
    const host = hostOf((destination, command) => destination === 'rack-host' && !command.includes('remove'))
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808')
    assert.match(made.text, /could not be made on shed .*; 1 step could not be taken back: run `scrum epic-team remove` on the machines it was made on\nrack \(rack-host\): rack-host refused$/)
  })

  it('asks no machine when the org has not the unit or the worker', () => {
    const { p, template, own } = setup([['lead', 'app']], ['app'])
    const host = hostOf(() => true)
    assert.equal(createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', keys: NO_KEYS, schedule: noSchedule, repos: ['example-org/app'] }, 'app#808').isOk, false)
    assert.equal(host.calls.length, 0)
  })
})

describe('what epic-team create runs on the other machines', () => {
  const config = JSON.stringify({ ...base, techlead: 'Lead', members: [], launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket } })

  it('writes the configuration so that the owner writes it and the group reads it, whatever the umask is', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'scrum-epic-mode-')), 'epic-9')
    const before = process.umask(0o077)
    try {
      assert.equal(writeTeamConfig(dir, config).isOk, true)
    } finally {
      process.umask(before)
    }
    assert.equal(statSync(join(dir, 'config.json')).mode & 0o777, 0o640)
  })

  it('writes the configuration into the state directory the environment names, once, and refuses what is not a configuration', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'scrum-epic-write-')), 'epic-9')
    assert.equal(writeTeamConfig(dir, config).isOk, true)
    assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), config)
    assert.match(writeTeamConfig(dir, config).text, /has a configuration already/)
    assert.match(writeTeamConfig(join(dir, '..', 'other'), '{}').text, /not valid/)
    assert.match(writeTeamConfig(join(dir, '..', 'other'), 'nope').text, /not valid/)
    assert.equal(existsSync(join(dir, '..', 'other')), false)
  })

  it('writes nowhere when the environment names no directory, since the default one is the state of a team that exists', () => {
    assert.match(writeTeamConfig(undefined, config).text, /SCRUM_STATE_DIR is not set/)
    assert.match(writeTeamConfig('', config).text, /SCRUM_STATE_DIR is not set/)
    assert.match(removeTeamConfig(undefined, NO_KEYS).text, /SCRUM_STATE_DIR is not set/)
  })

  it('takes away only a directory that holds nothing but the configuration it wrote', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'scrum-epic-remove-')), 'epic-9')
    assert.equal(removeTeamConfig(dir, NO_KEYS).isOk, true, 'nothing there is nothing to take away')
    writeTeamConfig(dir, config)
    writeFileSync(join(dir, 'acks.json'), '{}')
    assert.match(removeTeamConfig(dir, NO_KEYS).text, /holds more than the configuration/)
    rmSync(join(dir, 'acks.json'))
    mkdirSync(join(dir, 'cache'))
    writeFileSync(join(dir, 'cache', 'board.json'), '{}')
    assert.equal(removeTeamConfig(dir, NO_KEYS).isOk, true, 'the cache folder a run makes holds what can be made again')
    assert.equal(existsSync(dir), false)
  })
})
