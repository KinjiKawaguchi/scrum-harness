import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseGrants } from '../src/adapters/agency/grants.ts'
import { agencyWorkerKeys, publicKeyOf } from '../src/adapters/agency/worker-keys.ts'
import { parseConfig, type Config } from '../src/config.ts'
import type { RemoteHost } from '../src/ports/index.ts'
import { paths } from '../src/store.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { createEpicTeam, makeKeyHere, overlaid, removeTeamConfig, writeTeamConfig } from '../src/tickets/epic-team.ts'
import { lintWorkerKeys, readGrantRecord, refreshGrants, WARN_DAYS } from '../src/tickets/grants.ts'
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

describe('the grants the node lists', () => {
  it('reads one grant for each row, and nothing of the header or the note', () => {
    assert.deepEqual(parseGrants(LIST), [
      { team: 'personal/keel', agent: 'AgencyCore', state: 'revoked', expiresAt: '2026-12-07T06:21:34Z' },
      { team: 'acme/epic-808', agent: 'Epic808Worker', state: 'active', expiresAt: '2026-12-20T06:00:00Z' },
    ])
    assert.deepEqual(parseGrants(''), [])
  })

  it('is a section of the ticket configuration, with a program that is given by its path', () => {
    const valid = { worktrees: '/work/tickets', repos: { app: '/work/app' }, agent: 'AppWorker' }
    assert.deepEqual(parseTicket({ ...valid, grants: { command: ['/usr/bin/ssh', 'node', 'agency'] } })?.grants, { command: ['/usr/bin/ssh', 'node', 'agency'] })
    for (const bad of [{ command: ['ssh', 'node'] }, { command: [] }, {}, { command: ['/x'], extra: 1 }, 'x']) assert.equal(parseTicket({ ...valid, grants: bad }), null, JSON.stringify(bad))
  })
})

describe('M-WORKER-KEY-EXPIRES', () => {
  const config = parseConfig({ ...base, techlead: 'Lead', members: [], launch: { tmuxSession: 'team', defaults: {}, members: {}, ticket: { worktrees: '/w', repos: { app: '/a' }, agent: 'Epic808Worker' } } }) as Config
  const days = (count: number) => new Date(NOW.getTime() + count * 86_400_000).toISOString()
  const grant = (agent: string, state: string, count: number) => ({ team: 'acme/epic-808', agent, state, expiresAt: days(count) })
  const record = (...grants: ReturnType<typeof grant>[]) => ({ at: NOW.toISOString(), grants })

  it('says so for a Worker whose key works for 14 days or fewer, medium, naming when it stops', () => {
    const [finding] = lintWorkerKeys(record(grant('Epic808Worker', 'active', WARN_DAYS - 1)), config, NOW)
    assert.equal(finding?.rule, 'M-WORKER-KEY-EXPIRES')
    assert.equal(finding?.severity, 'medium')
    assert.equal(finding?.subject, 'Epic808Worker')
    assert.match(finding?.message ?? '', /stops working at .* \(in 13 days\)/)
    assert.equal(lintWorkerKeys(record(grant('epic808worker', 'active', WARN_DAYS)), config, NOW).length, 1, 'the name is compared without case, and 14 days is within')
  })

  it('says nothing for a key with more time, a key of another agent, a revoked or expired grant, or when another key of the Worker works for longer', () => {
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'active', WARN_DAYS + 1)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic809Worker', 'active', 3)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'revoked', 3), grant('Epic808Worker', 'expired', -3)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'active', 3), grant('Epic808Worker', 'active', 60)), config, NOW), [])
    assert.deepEqual(lintWorkerKeys(record(grant('Epic808Worker', 'active', -1)), config, NOW), [], 'an active grant past its expiry is no key that works')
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
    for (const bad of [{ agency: 'agency', dir: '/k' }, { agency: '/a' }, { agency: '/a', dir: '/k', x: 1 }, { agency: '/a', dir: '/k/../x' }, null, 'x']) assert.equal(parseMachines({ a: { keys: bad } }), null, JSON.stringify(bad))
  })
})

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
    const remote: RemoteHost = { run: (_destination, command) => { const words = command.slice(command.indexOf('epic-team')); calls.push(words.join(' ')); return answer(words) } }
    return { calls, remote }
  }

  it('makes the key on every machine that says where, and writes the grant commands with the public halves only', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { p, template, own } = setup(keysDir)
    const local = runOf()
    const host = hostOf((words) => (words[1] === 'key' ? { isOk: true, output: 'public-key PUB-RACK=' } : { isOk: true, output: 'ok' }))
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], keys: agencyWorkerKeys(local.run) }, 'app#808')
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
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], keys: agencyWorkerKeys(runOf().run) }, 'app#808')
    assert.equal(made.isOk, false)
    assert.match(made.text, /the key of the Worker could not be made on rack \(rack-host\): agency: cannot make it; nothing was made$/)
    assert.deepEqual(host.calls, ['epic-team write', 'epic-team key --machine rack', 'epic-team remove'])
    assert.equal(existsSync(join(own.dir, 'epic-808')), false)
    assert.equal(existsSync(join(own.dir, 'epic-808.agent-keys.txt')), false)
  })

  it('takes the local key file away when a machine after it fails, and leaves a key that was there already', () => {
    const keysDir = mkdtempSync(join(tmpdir(), 'scrum-epic-keyfiles-'))
    const { p, template, own } = setup(keysDir)
    const host = hostOf((words) => (words[1] === 'write' ? { isOk: false, output: 'refused' } : { isOk: true, output: 'ok' }))
    // remote machines are done first, so a failing remote leaves no local key to take away
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: host.remote, localMachine: 'box', repos: ['acme/app'], keys: agencyWorkerKeys(runOf().run) }, 'app#808')
    assert.equal(made.isOk, false)
    assert.equal(existsSync(join(keysDir, 'acme@epic-808@Epic808Worker.key')), false)
    const existing = join(keysDir, 'acme@epic-808@Epic808Worker.key')
    writeFileSync(existing, 'someone\'s')
    const failing = createEpicTeam({ epics: own, template, talkDir: p.talk, remote: hostOf(() => ({ isOk: true, output: 'public-key P=' })).remote, localMachine: 'box', repos: ['acme/app'], keys: agencyWorkerKeys(runOf(true).run) }, 'app#808')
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
    const made = createEpicTeam({ epics: own, template, talkDir: p.talk, remote, localMachine: 'box', repos: ['acme/app'], keys: { make: () => 'PUB=', remove: () => true } }, 'app#808')
    assert.equal(made.isOk, true, made.text)
    const there = JSON.parse(sent[0] ?? '{}') as { launch: { ticket: { worktrees: string } } }
    const here = JSON.parse(readFileSync(join(own.dir, 'epic-808', 'config.json'), 'utf8')) as { launch: { ticket: { worktrees: string } } }
    assert.equal(there.launch.ticket.worktrees, '/srv/tickets')
    assert.equal(here.launch.ticket.worktrees, '/w')
    const bad = setupOverlay(keysDir, { launch: { ticket: { maxSessions: 'many' } } })
    const refused = createEpicTeam({ epics: bad.own, template: bad.template, talkDir: bad.p.talk, remote, localMachine: 'box', repos: ['acme/app'], keys: { make: () => 'PUB=', remove: () => true } }, 'app#808')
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
