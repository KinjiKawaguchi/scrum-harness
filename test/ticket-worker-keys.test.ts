import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseGrants } from '../src/adapters/agency/grants.ts'
import { agencyWorkerKeys, publicKeyOf } from '../src/adapters/agency/worker-keys.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { RemoteHost, WorkerKeyPlan } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { createEpicTeam, makeKeyHere, overlaid, removeTeamConfig, writeTeamConfig } from '../src/tickets/epic-team.ts'
import { fingerprintOf, grantFileOf, parseGrantFile, revokeFileOf, revokeLinesOf } from '../src/tickets/grant-file.ts'
import { lintOrphanGrants, lintWorkerKeys, readGrantRecord, refreshGrants, WARN_DAYS } from '../src/tickets/grants.ts'
import { epicTeamNames } from '../src/tickets/epics.ts'
import { parseMachines } from '../src/tickets/machines.ts'
import { keyPlanOf } from '../src/tickets/worker-key.ts'
import { writeDefinition } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'
import { world } from './talk-fixture.ts'

const LIST = `FINGERPRINT       TEAM           AGENT       STATE    EXPIRES               LAST USED             LAST CALLER
18cd0130436154d7  personal/keel  AgencyCore  revoked  2026-12-07T06:21:34Z  2026-12-06T06:29:24Z  203.0.113.7
a1b2c3d4e5f60718  acme/epic-808  Epic808Worker  active   2026-12-20T06:00:00Z  -                     -
A grant holds for whoever has the key file, whatever session it was made for: revoke it when the agent's work ends (agency agent-key revoke <fingerprint>).
`

/** A key file in a folder with `mode`, asked to be removed; the folder is opened again before the answer is looked at. */
const removalIn = (mode: number): { readonly answer: string | null; readonly file: string; readonly isThere: boolean } => {
  const folder = mkdtempSync(join(tmpdir(), 'scrum-closed-keys-'))
  const file = join(folder, 'acme@app@AppWorker.key')
  writeFileSync(file, 'made up')
  chmodSync(folder, mode)
  try {
    const answer = agencyWorkerKeys().remove({ agency: '/bin/agency', file, org: 'acme', team: 'app', worker: 'AppWorker' })
    chmodSync(folder, 0o700)
    return { answer, file, isThere: existsSync(file) }
  } finally {
    chmodSync(folder, 0o700)
  }
}

describe('taking a key file away', { skip: process.getuid?.() === 0 ? 'root can look into every folder' : false }, () => {
  it('does not take a folder it cannot look into for a folder without the file, and says the command', () => {
    const { answer, file, isThere } = removalIn(0o000)
    assert.equal(isThere, true)
    assert.ok(answer?.includes('is not taken as removed'), String(answer))
    assert.ok(answer?.endsWith(`sudo rm -- '${file}'`), String(answer))
  })

  it('says why when the folder can be seen into and not written', () => {
    const { answer, isThere } = removalIn(0o500)
    assert.equal(isThere, true)
    assert.match(String(answer), /could not be removed \(E(ACCES|PERM)\)/)
  })

  it('answers that it is removed when it is, and when it was not there', () => {
    const { answer, file, isThere } = removalIn(0o700)
    assert.deepEqual([answer, isThere], [null, false])
    assert.equal(agencyWorkerKeys().remove({ agency: '/bin/agency', file, org: 'acme', team: 'app', worker: 'AppWorker' }), null)
  })
})

describe('the grants the node lists', () => {
  it('reads one grant for each row, and nothing of the header or the note', () => {
    assert.deepEqual(parseGrants(LIST), [
      { fingerprint: '18cd0130436154d7', team: 'personal/keel', agent: 'AgencyCore', state: 'revoked', expiresAt: '2026-12-07T06:21:34Z' },
      { fingerprint: 'a1b2c3d4e5f60718', team: 'acme/epic-808', agent: 'Epic808Worker', state: 'active', expiresAt: '2026-12-20T06:00:00Z' },
    ])
    assert.deepEqual(parseGrants(''), [])
  })

  it('is a section of the ticket configuration, with a program that is given by its path', () => {
    const valid = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker' }
    assert.deepEqual(parseTicket({ ...valid, grants: { command: ['/usr/bin/ssh', 'node', 'agency'] } })?.grants, { command: ['/usr/bin/ssh', 'node', 'agency'] })
    for (const bad of [{ command: ['ssh', 'node'] }, { command: [] }, {}, { command: ['/x'], extra: 1 }, 'x']) assert.equal(parseTicket({ ...valid, grants: bad }), null, JSON.stringify(bad))
  })
})

const PUB_A = 'EcBWaz2Twy/BGy1KuuIxOKFc7ISdWO58+N7GjGAru+k='
const FINGERPRINT_A = '18cd0130436154d7'

describe('M-WORKER-KEY-EXPIRES', () => {
  const config = parseConfig({
    ...base, techlead: 'Lead', members: [],
    runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } },
    launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'Epic808Worker' } },
  }) as Config
  const days = (count: number) => new Date(NOW.getTime() + count * 86_400_000).toISOString()
  const grant = (agent: string, state: string, count: number, extra: { fingerprint?: string; team?: string } = {}) => ({ fingerprint: extra.fingerprint ?? 'aaaaaaaaaaaaaaaa', team: extra.team ?? 'acme/epic-808', agent, state, expiresAt: days(count) })
  const record = (...grants: ReturnType<typeof grant>[]) => ({ at: NOW.toISOString(), grants })

  it('says so for each key of the Worker that works for 14 days or fewer, medium, by its fingerprint, naming the machine it was made on', () => {
    const made = [{ machine: 'rack', publicKey: PUB_A, fingerprint: FINGERPRINT_A }]
    const [finding] = lintWorkerKeys(record(grant('Epic808Worker', 'active', WARN_DAYS - 1, { fingerprint: FINGERPRINT_A })), config, NOW, made)
    assert.equal(finding?.rule, 'M-WORKER-KEY-EXPIRES')
    assert.equal(finding?.severity, 'medium')
    assert.equal(finding?.subject, FINGERPRINT_A)
    assert.match(finding?.message ?? '', /The key 18cd0130436154d7 of Epic808Worker, made on rack, stops working at .* \(in 13 days\)/)
    assert.equal(lintWorkerKeys(record(grant('epic808worker', 'active', WARN_DAYS)), config, NOW).length, 1, 'the name is compared without case, and 14 days is within')
    assert.match(lintWorkerKeys(record(grant('Epic808Worker', 'active', -1)), config, NOW)[0]?.message ?? '', /stopped working at/)
  })

  it('warns of a key that ends soon although another key of the Worker works for longer, and for each such key', () => {
    const found = lintWorkerKeys(record(grant('Epic808Worker', 'active', 3, { fingerprint: 'aaaaaaaaaaaaaaaa' }), grant('Epic808Worker', 'active', 60, { fingerprint: 'bbbbbbbbbbbbbbbb' }), grant('Epic808Worker', 'active', 5, { fingerprint: 'cccccccccccccccc' })), config, NOW)
    assert.deepEqual(found.map((one) => one.subject), ['aaaaaaaaaaaaaaaa', 'cccccccccccccccc'])
  })

  it('says nothing for a key with more time, a revoked grant, a key of another agent, or the same agent name in another team', () => {
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'active', WARN_DAYS + 1)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic809Worker', 'active', 3)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'revoked', 3)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'active', 3, { team: 'acme/epic-809' })), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'active', 3, { team: 'other/epic-808' })), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(null, config, NOW), [])
  })

  it('is kept by a refresh, which keeps what it had when the node cannot be asked', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'scrum-grants-')), 'grants.json')
    assert.equal(refreshGrants(fakePorts(), file, NOW), null, 'no section, nothing to ask')
    const listing = { list: () => parseGrants(LIST) }
    assert.equal(refreshGrants(fakePorts({ grants: listing }), file, NOW), null)
    assert.equal(readGrantRecord(file)?.grants.length, 2)
    const down = { list: () => { throw new Error('ssh: connect refused') } }
    assert.equal(refreshGrants(fakePorts({ grants: down }), file, NOW), 'ssh: connect refused')
    assert.equal(readGrantRecord(file)?.grants.length, 2)
  })
})

describe('M-WORKER-KEY-ORPHAN', () => {
  const config = parseConfig({
    ...base, techlead: 'Lead', members: [],
    runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'cicd' } },
    launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'CicdWorker', epics: { dir: '/teams', name: 'epic-{number}' } } },
  }) as Config
  const grant = (team: string, state = 'active', fingerprint = 'aaaaaaaaaaaaaaaa') => ({ fingerprint, team, agent: 'Epic808Worker', state, expiresAt: '2027-03-01T00:00:00Z' })
  const record = (...grants: ReturnType<typeof grant>[]) => ({ at: NOW.toISOString(), grants })

  it('names an active grant for an Epic team of the org that has no state directory, with the command that ends it', () => {
    const [finding] = lintOrphanGrants(record(grant('acme/epic-808')), config, ['epic-900'])
    assert.equal(finding?.rule, 'M-WORKER-KEY-ORPHAN')
    assert.equal(finding?.subject, 'aaaaaaaaaaaaaaaa')
    assert.match(finding?.fix ?? '', /agency agent-key revoke aaaaaaaaaaaaaaaa/)
  })

  it('says nothing for a team that is there, a grant that is ended, a team of another name or org, or a team with no epics', () => {
    assert.deepEqual(lintOrphanGrants(record(grant('acme/epic-808')), config, ['epic-808']), [])
    assert.deepEqual(lintOrphanGrants(record(grant('acme/epic-808', 'revoked')), config, []), [])
    assert.deepEqual(lintOrphanGrants(record(grant('acme/cicd'), grant('other/epic-808'), grant('acme/epic-x')), config, []), [])
    assert.deepEqual(lintOrphanGrants(record(grant('acme/epic-808')), { ...config, launch: { ...config.launch, ticket: { ...config.launch?.ticket, epics: undefined } } } as Config, []), [])
    assert.deepEqual(lintOrphanGrants(null, config, []), [])
  })

  it('says nothing when the folder of the Epic teams is not on this machine, and names the grant once it is there without the team', () => {
    const grants = record(grant('acme/epic-808', 'active', 'aaaaaaaaaaaaaaaa'), grant('acme/epic-809', 'active', 'bbbbbbbbbbbbbbbb'))
    assert.deepEqual(lintOrphanGrants(grants, config, null), [])
    assert.deepEqual(lintOrphanGrants(grants, config, []).map((finding) => finding.subject), ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'])
  })

  it('says nothing when the node is on another machine, whose Epic teams have their folders there, and still names the grant when the node is here', () => {
    const grants = record(grant('acme/epic-808', 'active', 'aaaaaaaaaaaaaaaa'))
    const withTicket = (extra: object): Config => ({ ...config, launch: { ...config.launch, ticket: { ...config.launch?.ticket, ...extra } } }) as Config
    assert.deepEqual(lintOrphanGrants(grants, withTicket({ grants: { command: ['/usr/bin/ssh', 'node-host', 'agency'] } }), []), [], 'the program is run over ssh')
    assert.deepEqual(lintOrphanGrants(grants, withTicket({ nodeMachine: 'rack', machines: { rack: { ssh: 'rack-host' } } }), []), [], 'the team names the machine of its node')
    assert.deepEqual(lintOrphanGrants(grants, withTicket({ grants: { command: ['/opt/agency/bin/agency'] } }), []).map((finding) => finding.subject), ['aaaaaaaaaaaaaaaa'], 'a node run here is still asked')
  })

  it('reads a folder that is not there as not known, and one that is there as the teams in it', () => {
    const epics = { dir: join(tmpdir(), `no-such-epics-${process.pid}`), name: 'epic-{number}', orphan: 'here' as const }
    assert.equal(epicTeamNames(epics), null)
    assert.equal(epicTeamNames(undefined), null)
    const dir = mkdtempSync(join(tmpdir(), 'epics-'))
    mkdirSync(join(dir, 'epic-808'))
    writeFileSync(join(dir, 'epic-808', 'config.json'), '{}')
    mkdirSync(join(dir, 'epic-900'))
    assert.deepEqual(epicTeamNames({ ...epics, dir }), ['epic-808'])
  })
})

describe('the grant file and the revoke file', () => {
  it('gives each key made the fingerprint the node lists it by, and the revoke commands from them', () => {
    assert.equal(fingerprintOf(PUB_A), FINGERPRINT_A)
    assert.equal(fingerprintOf('not-a-key'), null)
    const text = `# the key made on desk\nagency agent-key add --org acme --team epic-808 --as W --key ${PUB_A} --days 30\nnoise\n# the key made on rack\nagency agent-key add --org acme --team epic-808 --as W --key broken --days 30\n`
    assert.deepEqual(parseGrantFile(text), [{ machine: 'desk', publicKey: PUB_A, fingerprint: FINGERPRINT_A }])
    assert.equal(revokeLinesOf(parseGrantFile(text)), `# the key made on desk\nagency agent-key revoke ${FINGERPRINT_A}\n`)
  })

  it('is written by remove beside the state directory, from the keys that create made, and says where', () => {
    const root = mkdtempSync(join(tmpdir(), 'scrum-revoke-'))
    const stateDir = join(root, 'epic-808')
    const valid = JSON.stringify({ ...base, techlead: 'Lead', members: [] })
    assert.equal(writeTeamConfig(stateDir, valid).isOk, true)
    writeFileSync(grantFileOf(stateDir), `# the key made on desk\nagency agent-key add --org acme --team epic-808 --as W --key ${PUB_A} --days 30\n`)
    const said = removeTeamConfig(stateDir, { make: () => 'x', remove: () => null })
    assert.equal(said.isOk, true)
    assert.match(said.text, /the commands that end the grants of its keys, for the node's owner, are in .*epic-808\.agent-keys-revoke\.txt/)
    assert.equal(readFileSync(revokeFileOf(stateDir), 'utf8'), `# the key made on desk\nagency agent-key revoke ${FINGERPRINT_A}\n`)
    assert.match(removeTeamConfig(stateDir, { make: () => 'x', remove: () => null }).text, /is not there; the commands that end/, 'again, when the team is gone already')
    const none = join(root, 'epic-900')
    writeTeamConfig(none, valid)
    assert.doesNotMatch(removeTeamConfig(none, { make: () => 'x', remove: () => null }).text, /grants/)
  })
})

const KEYS = { agency: '/opt/agency', dir: '/keys' }

describe('the key of a Worker on a machine', () => {
  it('is made where the machine says, in a file named for the org, the team and the Worker', () => {
    const config = parseConfig({ ...base, techlead: 'Lead', members: [], runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } }, launch: { tmuxSession: 't', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'Epic808Worker', machines: { desk: { keys: KEYS }, bare: {} } } } }) as Config
    assert.deepEqual(keyPlanOf(config, 'desk'), { agency: '/opt/agency', file: '/keys/acme@epic-808@Epic808Worker.key', org: 'acme', team: 'epic-808', worker: 'Epic808Worker' })
    assert.match((keyPlanOf(config, 'bare') as { problem: string }).problem, /keys is not set/)
    const dashed = (org: string, team: string, worker: string) => (keyPlanOf(parseConfig({ ...base, techlead: 'Lead', members: [], runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org, team } }, launch: { tmuxSession: 't', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: worker, machines: { desk: { keys: KEYS } } } } }) as Config, 'desk') as { file: string }).file
    assert.notEqual(dashed('a-b', 'c', 'w'), dashed('a', 'b-c', 'w'), 'names with a hyphen in them do not make one file name')
    assert.equal(publicKeyOf('Wrote it.\nIts public key: AbC+/=\nThe owner grants it with:'), 'AbC+/=')
    assert.equal(publicKeyOf('nothing'), null)
  })

  it('takes a keys section of two absolute paths and nothing else', () => {
    assert.ok(parseMachines({ a: { keys: KEYS } }))
    for (const bad of [{ agency: 'agency', dir: '/k' }, { agency: '/a' }, { agency: '/a', dir: '/k', x: 1 }, { agency: '/a', dir: '/k/../x' }, { agency: '/a', dir: '/k', nodeDir: 'data' }, { agency: '/a', dir: '/k', nodeDir: '/d/../x' }, { agency: '/a', dir: '/k', nodeDir: 3 }, null, 'x']) assert.equal(parseMachines({ a: { keys: bad } }), null, JSON.stringify(bad))
    assert.ok(parseMachines({ a: { keys: { ...KEYS, nodeDir: '/srv/agency-node/data' } } }), 'the node\'s data directory is one more absolute path')
  })

  it('carries the data directory of the node there into the plan, and into the program\'s own words with --dir', () => {
    const config = parseConfig({ ...base, techlead: 'Lead', members: [], runtime: { talk: { enabled: true, rootKey: world().root.publicKey, owner: 'o', org: 'acme', team: 'epic-808' } }, launch: { tmuxSession: 't', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'Epic808Worker', machines: { rack: { keys: { ...KEYS, nodeDir: '/srv/node/data' } }, desk: { keys: KEYS } } } } }) as Config
    const rack = keyPlanOf(config, 'rack') as WorkerKeyPlan
    assert.equal(rack.nodeDir, '/srv/node/data')
    assert.equal('nodeDir' in (keyPlanOf(config, 'desk') as WorkerKeyPlan), false, 'a machine with no data directory runs the program as before')
    const calls: (readonly string[])[] = []
    agencyWorkerKeys((_command, args) => (calls.push(args), { status: 0, stdout: 'Its public key: PUB=', stderr: '' })).make(rack)
    assert.deepEqual(calls[0]?.slice(0, 4), ['agent-key', 'new', '--dir', '/srv/node/data'])
  })
})

/** A machine whose scheduler is not asked. */
const noSchedule = (): null => null

describe('scrum epic-team create, with keys', () => {
  const machines = { desk: { hostname: 'box', keys: { agency: '/opt/agency', dir: '' } }, rack: { ssh: 'rack-host', command: ['env', 'SCRUM_STATE_DIR=/srv/teams/{team}', '/srv/scrum'], keys: { agency: '/srv/agency', dir: '/srv/keys' } } }
  const setup = (keysDir: string) => {
    const w = world()
    const p = paths(mkdtempSync(join(tmpdir(), 'scrum-epic-keys-')))
    writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, units: [{ id: 'epic-808', label: 'x' }], agents: [{ id: 'epic808worker', label: 'Epic808Worker', unit: 'epic-808' }] }))
    const template = JSON.stringify({
      ...base, techlead: 'Lead', members: [],
      runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: '{team}' } },
      launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: '{worker}', machines: { ...machines, desk: { ...machines.desk, keys: { agency: '/opt/agency', dir: keysDir } } } } },
    })
    return { p, template, own: { dir: mkdtempSync(join(tmpdir(), 'scrum-epic-keys-teams-')), name: 'epic-{number}', orphan: 'here' as const } }
  }
  const runOf = (fails = false) => {
    const calls: { command: string; args: readonly string[] }[] = []
    return { calls, run: (command: string, args: readonly string[]) => { calls.push({ command, args }); const out = args[args.indexOf('--out') + 1] ?? ''; if (!fails) writeFileSync(out, 'private'); return fails ? { status: 1, stdout: '', stderr: 'agency: cannot make it' } : { status: 0, stdout: `Wrote ${out}\nIts public key: PUB-HERE=\n`, stderr: '' } } }
  }
  const hostOf = (answer: (words: readonly string[]) => { isOk: boolean; output: string }) => {
    const calls: string[] = []
    const schedules: { readonly destination: string; readonly command: readonly string[] }[] = []
    let scheduleAnswer: { isOk: boolean; output: string } = { isOk: true, output: 'ok' }
    const remote: RemoteHost = {
      run: (destination, command) => {
        if (command.includes('schedule')) {
          schedules.push({ destination, command })
          return scheduleAnswer
        }
        const words = command.slice(command.indexOf('epic-team'))
        calls.push(words.join(' '))
        return answer(words)
      },
    }
    return { calls, schedules, remote, failSchedule: (output: string) => { scheduleAnswer = { isOk: false, output } } }
  }

  it('makes the key on every machine that says where, and writes the grant commands with the public halves only', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { p, template, own } = setup(keysDir)
    const local = runOf()
    const host = hostOf((words) => (words[1] === 'key' ? { isOk: true, output: 'public-key PUB-RACK=' } : { isOk: true, output: 'ok' }))
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: agencyWorkerKeys(local.run) }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    assert.deepEqual(host.calls, ['epic-team write', 'epic-team key --machine rack'])
    assert.deepEqual(local.calls[0]?.args.slice(0, 8), ['agent-key', 'new', '--org', 'acme', '--team', 'epic-808', '--as', 'Epic808Worker'])
    assert.ok(existsSync(join(keysDir, 'acme@epic-808@Epic808Worker.key')))
    const file = readFileSync(join(own.dir, 'epic-808.agent-keys.txt'), 'utf8')
    assert.match(file, /agency agent-key add --org acme --team epic-808 --as Epic808Worker --key PUB-HERE= --days 30\n/)
    assert.match(file, /--key PUB-RACK= --days 30\n/)
    assert.doesNotMatch(file, /private/)
    assert.match(made.text, /epic-808\.agent-keys\.txt/)
  })

  it('makes nothing, and takes the key files away, when the key cannot be made on a machine', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { p, template, own } = setup(keysDir)
    const host = hostOf((words) => (words[1] === 'key' ? { isOk: false, output: 'agency: cannot make it' } : { isOk: true, output: 'ok' }))
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: agencyWorkerKeys(runOf().run) }, 'app#808')
    assert.equal(made.isOk, false)
    assert.match(made.text, /the key of the Worker could not be made on rack \(rack-host\): agency: cannot make it; nothing was made$/)
    assert.deepEqual(host.calls, ['epic-team write', 'epic-team key --machine rack', 'epic-team remove'])
    assert.equal(existsSync(join(own.dir, 'epic-808')), false)
    assert.equal(existsSync(join(own.dir, 'epic-808.agent-keys.txt')), false)
  })

  it('tells whoever makes the team what a machine said when its key could not be taken back', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { p, template, own } = setup(keysDir)
    const host = hostOf((words) => {
      if (words[1] === 'write') return { isOk: true, output: 'ok' }
      return { isOk: false, output: words[1] === 'key' ? 'agency: cannot make it' : 'by hand: sudo rm -- made-up.key' }
    })
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: agencyWorkerKeys(runOf().run) }, 'app#808')
    assert.match(made.text, /1 step could not be taken back[^\n]*\nrack \(rack-host\): by hand: sudo rm -- made-up\.key$/)
  })

  it('leaves the team and says why when the key of this machine is not known to be gone', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { template } = setup(keysDir)
    const stateDir = join(mkdtempSync(join(tmpdir(), 'scrum-epic-here-')), 'epic-808')
    assert.equal(writeTeamConfig(stateDir, JSON.stringify(JSON.parse(template.replaceAll('{team}', 'epic-808').replaceAll('{worker}', 'Epic808Worker')))).isOk, true)
    const removed = removeTeamConfig(stateDir, { make: () => 'P=', remove: () => 'not removed, run this' }, 'desk')
    assert.deepEqual(removed, { isOk: false, text: 'not removed, run this; once it is removed, run `scrum epic-team remove` without --machine' })
    assert.equal(existsSync(join(stateDir, 'config.json')), true)
  })

  it('takes the local key file away when a machine after it fails, and leaves a key that was there already', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { p, template, own } = setup(keysDir)
    const host = hostOf((words) => (words[1] === 'write' ? { isOk: false, output: 'refused' } : { isOk: true, output: 'ok' }))
    // remote machines are done first, so a failing remote leaves no local key to take away
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: agencyWorkerKeys(runOf().run) }, 'app#808')
    assert.equal(made.isOk, false)
    assert.equal(existsSync(join(keysDir, 'acme@epic-808@Epic808Worker.key')), false)
    const existing = join(keysDir, 'acme@epic-808@Epic808Worker.key')
    writeFileSync(existing, 'someone\'s')
    const failing = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: hostOf(() => ({ isOk: true, output: 'public-key P=' })).remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: agencyWorkerKeys(runOf(true).run) }, 'app#808')
    assert.match(failing.text, /the key of the Worker could not be made on desk: agency: cannot make it/)
    assert.equal(readFileSync(existing, 'utf8'), 'someone\'s', 'a key that was there before is not one this run made')
  })

  it('makes the key where it runs from the configuration of the new team, and takes it away with the team', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { template } = setup(keysDir)
    const stateDir = join(mkdtempSync(join(tmpdir(), 'scrum-epic-here-')), 'epic-808')
    const text = JSON.stringify(JSON.parse(template.replaceAll('{team}', 'epic-808').replaceAll('{worker}', 'Epic808Worker')))
    assert.equal(writeTeamConfig(stateDir, text).isOk, true)
    const config = parseConfig(JSON.parse(text)) as Config
    const made = makeKeyHere(config, 'desk', agencyWorkerKeys(runOf().run))
    assert.deepEqual(made, { isOk: true, text: 'public-key PUB-HERE=' })
    assert.match(makeKeyHere(config, 'nowhere', agencyWorkerKeys(runOf().run)).text, /keys is not set/)
    mkdirSync(keysDir, { recursive: true })
    assert.equal(removeTeamConfig(stateDir, agencyWorkerKeys(runOf().run), 'desk').isOk, true)
    assert.equal(existsSync(join(keysDir, 'acme@epic-808@Epic808Worker.key')), false)
    assert.equal(existsSync(stateDir), false)
  })
})

describe('what is laid over the team\'s configuration on one machine', () => {
  it('merges objects key by key and replaces any other value, changing neither side', () => {
    const raw = { a: { b: 1, c: [1, 2], d: { e: 1 } }, f: 'x' }
    const overlay = { a: { c: [3], d: { g: 2 } }, h: 1 }
    assert.deepEqual(overlaid(raw, overlay), { a: { b: 1, c: [3], d: { e: 1, g: 2 } }, f: 'x', h: 1 })
    assert.deepEqual(raw, { a: { b: 1, c: [1, 2], d: { e: 1 } }, f: 'x' })
    assert.deepEqual(overlaid(raw, undefined), raw)
    assert.equal(overlaid({ a: 1 }, 'text'), 'text')
  })

  it('is written to the machine it names and to no other, and an overlay that makes the configuration invalid stops the creation', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-overlay-keys-'))
    const { p, template, own } = setupOverlay(keysDir, { launch: { ticket: { worktrees: '/srv/tickets' } } })
    const sent: string[] = []
    const remote: RemoteHost = { run: (_destination, _command, input) => { if (input !== undefined) sent.push(input); return { isOk: true, output: 'public-key P=' } } }
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: { make: () => 'PUB=', remove: () => null } }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    const there = JSON.parse(sent[0] ?? '{}') as { launch: { ticket: { worktrees: string } } }
    const here = JSON.parse(readFileSync(join(own.dir, 'epic-808', 'config.json'), 'utf8')) as { launch: { ticket: { worktrees: string } } }
    assert.equal(there.launch.ticket.worktrees, '/srv/tickets')
    assert.equal(here.launch.ticket.worktrees, '/w')
    const bad = setupOverlay(keysDir, { launch: { ticket: { maxSessions: 'many' } } })
    const refused = createEpicTeam({ epics: bad.own, template: bad.template, talkDir: bad.p.talk, remote, localMachine: 'box', repos: ['acme/app'], schedule: noSchedule, keys: { make: () => 'PUB=', remove: () => null } }, 'app#808')
    assert.match(refused.text, /the configuration made for rack from the template and its `config` is not valid/)
  })
})

function setupOverlay(keysDir: string, overlay: Record<string, unknown>) {
  const w = world()
  const p = paths(mkdtempSync(join(tmpdir(), 'scrum-epic-overlay-')))
  writeDefinition(p.talk, 3, w.signedDefinition({ ...w.definition, units: [{ id: 'epic-808', label: 'x' }], agents: [{ id: 'epic808worker', label: 'Epic808Worker', unit: 'epic-808' }] }))
  const template = JSON.stringify({
    ...base, techlead: 'Lead', members: [],
    runtime: { talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: '{team}' } },
    launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: '{worker}', machines: { desk: { hostname: 'box' }, rack: { ssh: 'rack-host', command: ['/srv/scrum'], config: overlay } } } },
  })
  void keysDir
  return { p, template, own: { dir: mkdtempSync(join(tmpdir(), 'scrum-epic-overlay-teams-')), name: 'epic-{number}', orphan: 'here' as const } }
}
