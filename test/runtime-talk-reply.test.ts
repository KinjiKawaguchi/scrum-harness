import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRuntime } from '../src/agency-runtime/config.ts'
import { runRuntime, type RuntimeDeps } from '../src/agency-runtime/handle.ts'
import { parseRuntimeRequest } from '../src/agency-runtime/request.ts'
import type { Config } from '../src/config.ts'
import { paths, type Paths } from '../src/store.ts'
import { deliverQueued } from '../src/talk/deliver.ts'
import { captureReply } from '../src/talk/reply.ts'
import { awaitingOf, createMessage, readFeed, readMessage } from '../src/talk/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as baseConfig } from './helpers.ts'
import { NOW, queue, talkConfig, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const SECOND = '11112233445566778899aabbccddeeff'
type Answer = { result?: Record<string, unknown>; error?: { status: number; message: string } }

describe('the talkReply op', () => {
  let p: Paths
  let w: World
  let config: Config
  const talk = (): string => join(p.dir, 'talk')
  const deps = (on: Config = config): RuntimeDeps => ({ p, config: on, now: NOW, ports: fakePorts(), spawnRefresh: () => undefined, spawnUsageIndex: () => undefined })
  const call = (request: Record<string, unknown>, on?: Config): Answer => JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', ...request }), deps(on)).stdout) as Answer
  const reply = (extra: Record<string, unknown> = {}): Answer => call({ op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'The sign-in page is done.', ...extra })
  /** The messages are queued, and delivered to SWE1 in the session `s1`. */
  const delivered = (seeds: readonly { id?: string }[] = [{}]): void => {
    queue(w, talk(), seeds)
    deliverQueued(talk(), config, 'SWE1', NOW, 's1')
  }
  const entries = () => readFeed(talk()).filter((entry) => entry.kind === 'reply' || entry.kind === 'held')

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-talk-reply-')))
    w = world()
    config = talkConfig(baseConfig, w)
  })

  it('is listed by describe only while messages are on, and refused with a 404 while they are off', () => {
    assert.ok((call({ op: 'describe' }).result?.ops as string[]).includes('talkReply'))
    const off = { ...baseConfig, runtime: parseRuntime({}) } as Config
    assert.ok(!(call({ op: 'describe' }, off).result?.ops as string[]).includes('talkReply'))
    assert.equal(call({ op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'a' }, off).error?.status, 404)
  })

  describe('a message delivered to the agent', () => {
    beforeEach(() => delivered())

    it('is answered with the entry that `Stop` makes: kind reply, named by the message, by the agent, with the text', () => {
      assert.deepEqual(reply(), { result: {} })
      assert.deepEqual(entries().map(({ seq: _seq, at: _at, ...entry }) => entry), [{ id: `r-${ID}`, kind: 'reply', member: 'owner', participant: 'SWE1', inReplyTo: [ID], text: 'The sign-in page is done.' }])
      assert.equal(readFeed(talk()).at(-1)?.at, NOW.toISOString())
    })

    it('is what the `conversation` op returns: a reply entry that names the message, in the same feed, after the entry of its delivery', () => {
      reply()
      const { entries: fed } = call({ op: 'conversation', limit: 10 }).result as { entries: { id: string; kind: string; participant: string; message?: string; inReplyTo?: string[]; text?: string }[] }
      assert.deepEqual(fed.map((entry) => [entry.id, entry.kind, entry.message, entry.inReplyTo]), [[`d-${ID}`, 'delivered', ID, undefined], [`r-${ID}`, 'reply', undefined, [ID]]])
      assert.deepEqual([fed[1]?.participant, fed[1]?.text], ['SWE1', 'The sign-in page is done.'])
    })

    it('is a held entry in the same feed, without the text, for a reply that looks like a secret', () => {
      reply({ text: `ghp_${'a1B2'.repeat(6)}` })
      const { entries: fed } = call({ op: 'conversation', limit: 10 }).result as { entries: { id: string; kind: string; inReplyTo?: string[]; text?: string }[] }
      assert.deepEqual(fed.slice(1).map((entry) => [entry.id, entry.kind, entry.inReplyTo, entry.text]), [[`r-${ID}`, 'held', [ID], undefined]])
    })

    it('spends the message\'s turn: it no longer waits for `Stop`, which then adds nothing', () => {
      const marker = join(awaitingOf(talk(), 'SWE1'), ID)
      assert.equal(existsSync(marker), true)
      reply()
      assert.equal(existsSync(marker), false)
      assert.equal(readMessage(talk(), ID)?.repliedAt, NOW.toISOString())
      assert.equal(captureReply(talk(), config, 'SWE1', 's1', NOW, () => 'the final message'), 'none')
      assert.equal(entries().length, 1)
    })

    it('trims the text, and keeps the line feed and the tab', () => {
      assert.deepEqual(reply({ text: '  line 1\n\tline 2  ' }), { result: {} })
      assert.equal(entries()[0]?.text, 'line 1\n\tline 2')
    })

    it('refuses an empty text, one over 4,000 characters, and a character the rule refuses (400), and the message still waits', () => {
      for (const text of ['', '  \n ', 'x'.repeat(4001), 'a\u001bb', 'a‮b', 'a​b', 'lone \ud800 surrogate']) {
        const { error } = reply({ text })
        assert.equal(error?.status, 400, JSON.stringify(text.slice(0, 20)))
        assert.doesNotMatch(error?.message ?? '', /\u001b|‮|​/)
      }
      assert.deepEqual(entries(), [])
      assert.equal(readMessage(talk(), ID)?.repliedAt, undefined)
      assert.equal(existsSync(join(awaitingOf(talk(), 'SWE1'), ID)), true)
      assert.deepEqual(reply({ text: 'x'.repeat(4000) }), { result: {} })
    })

    it('holds a text that looks like a secret: an entry of the kind held with no text, `{ held: true }` back, and the turn spent', () => {
      const secret = `my token is ghp_${'a1B2'.repeat(6)}`
      assert.deepEqual(reply({ text: secret }), { result: { held: true } })
      const [entry] = entries()
      assert.deepEqual([entry?.kind, entry?.text, entry?.inReplyTo, entry?.id], ['held', undefined, [ID], `r-${ID}`])
      assert.doesNotMatch(JSON.stringify(readFeed(talk())), /ghp_/)
      assert.equal(readMessage(talk(), ID)?.repliedAt, NOW.toISOString())
      assert.equal(existsSync(join(awaitingOf(talk(), 'SWE1'), ID)), false)
    })

    it('does not count a held answer as an answer: the agent writes it again, and the rewrite is held by the same check', () => {
      const secret = `my token is ghp_${'a1B2'.repeat(6)}`
      assert.deepEqual(reply({ text: secret }), { result: { held: true } })
      assert.deepEqual(reply({ text: `again: ${secret}` }), { result: { held: true } })
      assert.deepEqual(reply({ text: 'g h p _ a1B2a1B2a1B2a1B2a1B2a1B2' }), { result: { held: true } })
      assert.deepEqual(reply({ text: 'The sign-in page is done.' }), { result: {} })
      assert.deepEqual(entries().map((entry) => [entry.id, entry.kind, entry.inReplyTo, entry.text]), [
        [`r-${ID}`, 'held', [ID], undefined],
        [`r-${ID}-2`, 'held', [ID], undefined],
        [`r-${ID}-3`, 'held', [ID], undefined],
        [`r-${ID}-4`, 'reply', [ID], 'The sign-in page is done.'],
      ])
      assert.doesNotMatch(JSON.stringify(readFeed(talk())), /ghp_|a1B2/)
    })

    it('is answered once an answer that was not held exists: then a second reply is a 409 and adds nothing', () => {
      reply({ text: `my token is ghp_${'a1B2'.repeat(6)}` })
      assert.deepEqual(reply(), { result: {} })
      assert.equal(reply({ text: 'again' }).error?.status, 409)
      assert.equal(entries().length, 2)
    })

    it('lets the agent write it again after `Stop` held its reply, which a message answered at `Stop` does not', () => {
      assert.equal(captureReply(talk(), config, 'SWE1', 's1', NOW, () => `the token is ghp_${'a1B2'.repeat(6)}`), 'held')
      assert.equal(existsSync(join(awaitingOf(talk(), 'SWE1'), ID)), false)
      assert.deepEqual(reply({ text: 'No token here.' }), { result: {} })
      assert.deepEqual(entries().map((entry) => [entry.id, entry.kind]), [[`r-${ID}`, 'held'], [`r-${ID}-2`, 'reply']])
      assert.equal(reply({ text: 'again' }).error?.status, 409)
    })

    it('still refuses a message whose turn passed without an answer, and one answered at `Stop`', () => {
      assert.equal(captureReply(talk(), config, 'SWE1', 's1', NOW, () => null), 'none')
      assert.equal(reply().error?.status, 409)
    })

    it('is answered once: a second reply is a 409 and adds nothing', () => {
      reply()
      assert.equal(reply({ text: 'again' }).error?.status, 409)
      assert.equal(entries().length, 1)
    })

    it('is answered once also after `Stop` took the reply', () => {
      assert.equal(captureReply(talk(), config, 'SWE1', 's1', NOW, () => 'the final message'), 'recorded')
      assert.equal(reply().error?.status, 409)
      assert.equal(entries().length, 1)
    })

    it('is refused to another participant (403), the lead too, and to the owner and a stranger, and writes nothing', () => {
      assert.equal(reply({ from: 'SWE2' }).error?.status, 403)
      assert.equal(reply({ from: 'TechLead' }).error?.status, 403)
      assert.equal(reply({ from: 'owner' }).error?.status, 403)
      assert.equal(reply({ from: 'stranger' }).error?.status, 404)
      assert.deepEqual(entries(), [])
      assert.equal(readMessage(talk(), ID)?.repliedAt, undefined)
    })

    it('answers a message that is not there with a 404', () => {
      assert.equal(reply({ inReplyTo: SECOND }).error?.status, 404)
    })

    it('refuses another org or team (404)', () => {
      assert.equal(call({ op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'a', org: 'other' }).error?.status, 404)
      assert.equal(call({ op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'a', team: 'other' }).error?.status, 404)
      assert.deepEqual(entries(), [])
    })

    it('does not put the text into a refusal', () => {
      assert.doesNotMatch(reply({ from: 'SWE2', text: 'secret words' }).error?.message ?? '', /secret words/)
      assert.doesNotMatch(reply({ text: 'secret words\u001b' }).error?.message ?? '', /secret words/)
    })

    it('does not answer a record whose signature does not hold, as a hand-written record would not (404)', () => {
      const record = readMessage(talk(), ID)!
      const body = { ...(record.signed.body as object), text: 'Forged words.' }
      createMessage(talk(), { ...record, id: SECOND, signed: { ...record.signed, body: { ...body, id: SECOND } }, state: 'delivered', deliveredAt: NOW.toISOString() })
      assert.equal(reply({ inReplyTo: SECOND }).error?.status, 404)
      assert.deepEqual(entries(), [])
    })

    /** Writes `by` into the stored record of a delivered message, leaving the signed document as it is, as an agent that can write the file could. */
    const forgeMember = (id: string, by: string): void => {
      const file = join(talk(), 'messages', `${id}.json`)
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), by }))
    }

    it('names the member the verified message names, not the `by` of the stored record, which an agent can change', () => {
      forgeMember(ID, 'mallory')
      assert.deepEqual(reply(), { result: {} })
      assert.equal(entries()[0]?.member, 'owner')
    })

    it('names the same member in a held entry', () => {
      forgeMember(ID, 'mallory')
      reply({ text: `ghp_${'a1B2'.repeat(6)}` })
      assert.deepEqual([entries()[0]?.kind, entries()[0]?.member], ['held', 'owner'])
    })

    it('does the same at `Stop`: the reply it takes names the member the verified message names', () => {
      forgeMember(ID, 'mallory')
      assert.equal(captureReply(talk(), config, 'SWE1', 's1', NOW, () => 'the final message'), 'recorded')
      assert.equal(entries()[0]?.member, 'owner')
    })

    it('does not answer a message that was signed for another participant, though it is filed under this one (404)', () => {
      const record = readMessage(talk(), ID)!
      const signed = w.message({ to: 'SWE2', id: SECOND })
      createMessage(talk(), { ...record, id: SECOND, to: 'SWE2', participant: 'SWE1', signed, state: 'delivered', deliveredAt: NOW.toISOString() })
      assert.equal(reply({ inReplyTo: SECOND }).error?.status, 404)
      assert.deepEqual(entries(), [])
    })

    it('verifies the signature as of the time of delivery, so a long turn does not make it too old', () => {
      const late = new Date(NOW.getTime() + 3 * 3_600_000)
      const output = JSON.parse(runRuntime(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'Done.' }), { ...deps(), now: late }).stdout) as Answer
      assert.deepEqual(output, { result: {} })
    })

    it('answers 503 while another process holds the store\'s lock, and writes nothing', () => {
      writeFileSync(join(talk(), 'store.lock'), String(process.ppid))
      assert.equal(reply().error?.status, 503)
      assert.deepEqual(entries(), [])
    })
  })

  it('does not answer a message that is only queued, or that expired, or that was refused (409)', () => {
    queue(w, talk(), [{ id: ID }, { id: SECOND }])
    assert.equal(reply().error?.status, 409)
    const later = new Date(NOW.getTime() + 2 * 3_600_000)
    deliverQueued(talk(), config, 'SWE1', later, 's1')
    assert.equal(readMessage(talk(), ID)?.state, 'expired')
    assert.equal(reply().error?.status, 409)
    assert.deepEqual(entries(), [])
  })

  it('answers the one message it names, and leaves the others of the turn waiting for `Stop`', () => {
    delivered([{ id: ID }, { id: SECOND }])
    assert.deepEqual(reply({ inReplyTo: SECOND }), { result: {} })
    assert.equal(readMessage(talk(), ID)?.repliedAt, undefined)
    assert.equal(captureReply(talk(), config, 'SWE1', 's1', NOW, () => 'the final message'), 'recorded')
    assert.deepEqual(entries().map((entry) => [entry.id, entry.inReplyTo]), [[`r-${SECOND}`, [SECOND]], [`r-${ID}`, [ID]]])
  })

  describe('the request as parsed', () => {
    const parse = (extra: object) => parseRuntimeRequest(JSON.stringify({ runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'ok', ...extra }))
    it('takes a message id, a name and a text', () => {
      assert.deepEqual(parse({}), { runtime: 'agency-runtime/1', org: 'acme', team: 'app', op: 'talkReply', inReplyTo: ID, from: 'SWE1', text: 'ok' })
    })
    it('refuses what does not fit (400): an id that is not 32 hex digits, a feed entry id, a list, no name, a text that is not a string', () => {
      for (const extra of [{ inReplyTo: 'nope' }, { inReplyTo: `d-${ID}` }, { inReplyTo: [ID] }, { inReplyTo: ID.toUpperCase() }, { from: '' }, { from: 'x'.repeat(81) }, { text: 5 }]) {
        assert.equal((parse(extra) as { status?: number }).status, 400, JSON.stringify(extra))
      }
    })
  })
})
