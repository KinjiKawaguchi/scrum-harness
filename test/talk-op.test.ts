import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { peopleOf } from '../src/agency-runtime/people.ts'
import type { Config } from '../src/config.ts'
import { paths, readText, type Paths } from '../src/store.ts'
import { appendFeed, KEEP_ENTRIES, prune, readFeed, readMessage } from '../src/talk/store.ts'
import { talkWithFor, talkWithOf } from '../src/talk/target.ts'
import { config as baseConfig } from './helpers.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const mode = (path: string): number => statSync(path).mode & 0o777

describe('the message and conversation ops', () => {
  let p: Paths
  let w: World
  let config: Config
  const deps = (now: Date = NOW, on: Config = config): RuntimeDeps => ({ p, config: on, now, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const call = (request: Record<string, unknown>, now?: Date, on?: Config): { readonly result?: any; readonly error?: { status: number; message: string } } =>
    JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps(now, on)).stdout)
  const send = (changes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, now?: Date) =>
    call({ op: 'message', signed: w.message({ to: 'SWE1', ...changes }), definition: w.signedDefinition(), ...extra }, now)
  const talkDir = (): string => join(p.dir, 'talk')

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-')))
    w = world()
    config = { ...baseConfig, runtime: parseRuntime({ talk: { enabled: true, rootKey: w.root.publicKey, owner: 'owner', org: 'acme', team: 'app' } }) } as Config
  })

  it('lists message and conversation in describe only when messages are on and pinned', () => {
    assert.ok(call({ op: 'describe' }).result.ops.includes('message') && call({ op: 'describe' }).result.ops.includes('conversation'))
    const off = { ...baseConfig, runtime: parseRuntime({}) } as Config
    assert.ok(!call({ op: 'describe' }, undefined, off).result.ops.includes('message'))
    assert.equal(call({ op: 'message', signed: {}, definition: null }, undefined, off).error?.status, 404)
    assert.equal(call({ op: 'conversation', limit: 10 }, undefined, off).error?.status, 404)
  })

  it('stores a verified message as queued for the agent its target names, and answers {}', () => {
    assert.deepEqual(send(), { result: {} })
    const stored = readMessage(talkDir(), ID)
    assert.deepEqual([stored?.state, stored?.participant, stored?.by, stored?.expiresAt], ['queued', 'SWE1', 'owner', '2026-11-29T12:30:00.000Z'])
    assert.deepEqual((stored?.signed.body as { text: string }).text, 'Where are we on the sign-in page?')
    assert.equal(stored?.definitionVersion, 3)
    assert.ok(existsSync(join(talkDir(), 'definitions', '3.json')))
    assert.equal(readdirSync(join(talkDir(), 'inbox')).flatMap((one) => readdirSync(join(talkDir(), 'inbox', one))).join(), ID)
  })

  it('keeps the store to the node\'s user: directories 0700, files 0600', () => {
    send()
    for (const dir of [talkDir(), join(talkDir(), 'messages'), join(talkDir(), 'inbox')]) assert.equal(mode(dir), 0o700, dir)
    assert.equal(mode(join(talkDir(), 'messages', `${ID}.json`)), 0o600)
  })

  it('answers {} again for the same id and changes nothing, even after the message expired', () => {
    send()
    const before = readText(join(talkDir(), 'messages', `${ID}.json`))
    assert.deepEqual(send(), { result: {} })
    assert.equal(readText(join(talkDir(), 'messages', `${ID}.json`)), before)
    call({ op: 'conversation', limit: 10 }, new Date(NOW.getTime() + 2 * 3600_000))
    assert.equal(readMessage(talkDir(), ID)?.state, 'expired')
    assert.deepEqual(send({}, {}, new Date(NOW.getTime() + 3 * 3600_000)), { result: {} })
    assert.equal(readMessage(talkDir(), ID)?.state, 'expired')
    assert.equal(readdirSync(join(talkDir(), 'messages')).length, 1)
  })

  it('refuses with 400 and one reason word, stores nothing, and the answer holds no word of the text', () => {
    const answer = call({ op: 'message', signed: w.message({ to: 'SWE1' }, undefined, 'laptop'), definition: w.signedDefinition() })
    assert.deepEqual(answer, { error: { status: 400, message: 'device' } })
    assert.equal(existsSync(join(talkDir(), 'messages')), false)
    assert.equal(JSON.stringify(answer).includes('sign-in'), false)
    assert.equal(readText(p.errors), '')
  })

  it('is pinned to its org: two orgs with the same root key and the same team id do not swap messages', () => {
    const beta = { ...w.definition, org: 'beta' }
    const betaMessage = w.message({ to: 'SWE1', org: 'beta' })
    // The call names this org, but the message and the definition are beta's (the same root key signed both).
    assert.deepEqual(call({ op: 'message', signed: betaMessage, definition: w.signedDefinition(beta) }), { error: { status: 400, message: 'definition' } })
    // The call is about beta: this harness serves acme.
    assert.equal(call({ op: 'message', org: 'beta', signed: betaMessage, definition: w.signedDefinition(beta) }).error?.status, 404)
    // A message signed for beta with acme's definition is not acme's message.
    assert.deepEqual(call({ op: 'message', signed: betaMessage, definition: w.signedDefinition() }), { error: { status: 400, message: 'malformed' } })
    assert.equal(existsSync(join(talkDir(), 'messages')), false)
    // A beta definition on a view call does not raise the highest version of acme's.
    call({ op: 'view', definition: w.signedDefinition({ ...beta, version: 9 }) })
    assert.deepEqual(send(), { result: {} })
  })

  it('is pinned to its team: a call about another team is a 404, and a message signed for another team is refused before anything is stored', () => {
    assert.equal(call({ op: 'message', team: 'other', signed: w.message({ to: 'SWE1', team: 'other' }), definition: w.signedDefinition() }).error?.status, 404)
    assert.deepEqual(send({ team: 'other' }), { error: { status: 400, message: 'malformed' } })
    assert.equal(existsSync(join(talkDir(), 'messages')), false)
  })

  it('refuses a message whose by the node labelled differently from the definition', () => {
    assert.deepEqual(send({}, { by: 'bob' }), { error: { status: 400, message: 'malformed' } })
  })

  it('answers 404 for a target no agent has, for a reserved name, and for the owner, before anything is stored', () => {
    for (const to of ['nobody', 'owner', 'board', 'TechLead2']) {
      assert.equal(send({ to }).error?.status, 404, to)
    }
    assert.equal(existsSync(join(talkDir(), 'messages')), false)
    assert.equal(send({ to: 'TechLead' }).error, undefined)
  })

  it('gives a target to each agent that fits, and a hashed one to a name that does not, and none to a name two agents would share', () => {
    assert.equal(talkWithOf('SWE1'), 'SWE1')
    assert.match(talkWithOf('SWE1 (2)'), /^m-[0-9a-f]{12}$/)
    assert.match(talkWithOf('SWE#1'), /^m-[0-9a-f]{12}$/)
    for (const name of ['SWE.1', '..', '.', '-lead', '_lead', 'a b', 'x'.repeat(121)]) assert.match(talkWithOf(name), /^m-[0-9a-f]{12}$/, name)
    for (const name of ['lead', 'SWE1', '1lead', 'a_b-c', 'x'.repeat(120)]) assert.equal(talkWithOf(name), name)
    assert.equal(talkWithFor(config, 'SWE2'), 'SWE2')
    assert.equal(talkWithFor(config, 'owner'), null)
    const clash = { ...config, techlead: 'A B', members: ['A B', 'SWE1'] } as Config
    assert.match(talkWithFor(clash, 'A B') ?? '', /^m-/)
  })

  it('puts talkWith on each agent of the view only while messages are on', () => {
    const members = [{ name: 'SWE1', state: 'idle' as const, since: null }, { name: 'TechLead', state: 'busy' as const, since: null }]
    const on = peopleOf(members, [], [], config, NOW)
    assert.deepEqual(on.filter((one) => one.kind === 'agent').map((one) => (one as { talkWith?: string }).talkWith), ['SWE1', 'TechLead'])
    assert.equal('talkWith' in (on.find((one) => one.kind === 'human') ?? {}), false)
    const off = peopleOf(members, [], [], { ...baseConfig, runtime: parseRuntime({}) } as Config, NOW)
    assert.equal(off.some((one) => 'talkWith' in one), false)
  })

  it('settles a message that waited past its hour as expired, once, and never stores it again', () => {
    send()
    const later = new Date(NOW.getTime() + 61 * 60_000)
    const feed = call({ op: 'conversation', limit: 10 }, later).result
    assert.deepEqual(feed.entries.map((one: any) => [one.kind, one.member, one.participant, one.message]), [['expired', 'owner', 'SWE1', ID]])
    assert.equal(call({ op: 'conversation', limit: 10 }, later).result.entries.length, 1)
    assert.equal(readMessage(talkDir(), ID)?.state, 'expired')
    assert.equal(readdirSync(join(talkDir(), 'inbox')).flatMap((one) => readdirSync(join(talkDir(), 'inbox', one))).length, 0)
  })

  it('reads the feed after a cursor, in pages, and from the start for a cursor it does not know', () => {
    for (const n of [1, 2, 3]) appendFeed(talkDir(), { id: `x-${n}`, at: NOW.toISOString(), kind: 'expired', member: 'owner', participant: 'SWE1', message: ID })
    const first = call({ op: 'conversation', limit: 2 }).result
    assert.deepEqual([first.entries.map((one: any) => one.id), first.truncated, first.cursor], [['x-1', 'x-2'], true, 'c2'])
    assert.equal('seq' in first.entries[0], false)
    const second = call({ op: 'conversation', limit: 2, after: first.cursor }).result
    assert.deepEqual([second.entries.map((one: any) => one.id), second.truncated, second.cursor], [['x-3'], false, 'c3'])
    assert.equal(call({ op: 'conversation', limit: 5, after: 'zzz' }).result.entries.length, 3)
    assert.equal(call({ op: 'conversation', limit: 5, after: 'c3' }).result.entries.length, 0)
    assert.equal(call({ op: 'conversation', limit: 0 }).error?.status, 400)
    assert.equal(call({ op: 'conversation', limit: 5, after: 'a b' }).error?.status, 400)
  })

  it('keeps a cursor good when old entries are dropped: sequence numbers only grow', () => {
    const dir = talkDir()
    for (let n = 1; n <= KEEP_ENTRIES + 5; n += 1) appendFeed(dir, { id: `x-${n}`, at: NOW.toISOString(), kind: 'expired', member: 'owner', participant: 'SWE1', message: ID })
    prune(dir, NOW)
    const kept = readFeed(dir)
    assert.equal(kept.length, KEEP_ENTRIES)
    assert.equal(kept[0]?.seq, 6)
    appendFeed(dir, { id: 'x-last', at: NOW.toISOString(), kind: 'expired', member: 'owner', participant: 'SWE1', message: ID })
    const page = call({ op: 'conversation', limit: 500, after: `c${KEEP_ENTRIES + 5}` }).result
    assert.deepEqual(page.entries.map((one: any) => one.id), ['x-last'])
  })

  it('drops a message and its entries after 30 days', () => {
    send()
    appendFeed(talkDir(), { id: 'x-old', at: NOW.toISOString(), kind: 'expired', member: 'owner', participant: 'SWE1', message: ID })
    prune(talkDir(), new Date(NOW.getTime() + 31 * 24 * 3600_000))
    assert.equal(readMessage(talkDir(), ID), null)
    assert.equal(readFeed(talkDir()).length, 0)
  })

  it('refuses a version of the definition lower than one the node passed on a view call, so a replayed version fails', () => {
    // The view call itself has no board to read here (a 503); what matters is the version it leaves behind.
    call({ op: 'view', definition: w.signedDefinition({ ...w.definition, version: 5 }) })
    assert.deepEqual(send(), { error: { status: 400, message: 'definition' } })
    assert.deepEqual(send({ id: 'ffeeddccbbaa99887766554433221100' }, {}, undefined), { error: { status: 400, message: 'definition' } })
  })

  it('raises the highest version when a message is stored, so a lower version is refused after it', () => {
    assert.deepEqual(send(), { result: {} })
    assert.equal(readFileSync(join(talkDir(), 'definition-version'), 'utf8').trim(), '3')
    const older = w.signedDefinition({ ...w.definition, version: 2 })
    assert.deepEqual(call({ op: 'message', signed: w.message({ to: 'SWE1', id: 'ffeeddccbbaa99887766554433221100' }), definition: older }), { error: { status: 400, message: 'definition' } })
  })

  it('takes the signed message and the definition at the top level only, and refuses a message object', () => {
    const answer = call({ op: 'message', message: { signed: w.message({ to: 'SWE1' }), definition: w.signedDefinition() } })
    assert.equal(answer.error?.status, 400)
    assert.equal(existsSync(join(talkDir(), 'messages')), false)
  })

  it('reads waitSeconds from 0 to 15 and answers at once', () => {
    assert.deepEqual(call({ op: 'conversation', limit: 5, waitSeconds: 15 }).result.entries, [])
    assert.equal(call({ op: 'conversation', limit: 5, waitSeconds: 16 }).error?.status, 400)
    assert.equal(call({ op: 'conversation', limit: 5, waitSeconds: 1.5 }).error?.status, 400)
  })

  it('does not raise the highest version from a definition another key signed, or of another org', () => {
    call({ op: 'view', definition: w.signedDefinition({ ...w.definition, version: 9 }, w.device) })
    call({ op: 'view', definition: w.signedDefinition({ ...w.definition, version: 9, org: 'other' }) })
    assert.deepEqual(send(), { result: {} })
  })
})
