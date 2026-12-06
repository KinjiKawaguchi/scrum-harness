import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.ts'
import { deliverQueued, isMemberId, isReasonWord } from '../src/talk/deliver.ts'
import { inboxOf, readFeed, readMessage, writeDefinition } from '../src/talk/store.ts'
import { paths, type Paths } from '../src/store.ts'
import { config as baseConfig } from './helpers.ts'
import { AT, NOW, p256Signer, queue, talkConfig, world, type World } from './talk-fixture.ts'

const ID = '00112233445566778899aabbccddeeff'
const SECRET = 'rm -rf the branches'

describe('a message that is refused when it comes to be delivered leaves a refused entry', () => {
  let p: Paths
  let w: World
  let config: Config
  const dir = (): string => p.talk
  const deliver = (now: Date = NOW): string | null => deliverQueued(dir(), config, 'SWE1', now, 'sid-1')
  const refusedEntries = () => readFeed(dir()).filter((entry) => entry.kind === 'refused')

  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-refused-entry-')))
    w = world()
    config = talkConfig(baseConfig, w)
  })

  /** What an agent of the same OS user can write: a record file and an empty marker. */
  function handWritten(extra: Record<string, unknown> = {}): void {
    mkdirSync(join(dir(), 'messages'), { recursive: true })
    writeFileSync(join(dir(), 'messages', `${ID}.json`), JSON.stringify({ id: ID, to: 'SWE1', participant: 'SWE1', at: AT, expiresAt: '2099-01-01T00:00:00Z', by: 'owner', byLabel: 'Alice', text: SECRET, state: 'queued', ...extra }))
    mkdirSync(inboxOf(dir(), 'SWE1'), { recursive: true })
    writeFileSync(join(inboxOf(dir(), 'SWE1'), ID), '')
  }

  it('carries the one reason word the record keeps, for the message, the member and the agent, and never the text', () => {
    queue(w, dir(), [])
    handWritten({ signed: w.message({ to: 'SWE1', text: SECRET }, p256Signer()) })
    assert.equal(deliver(), null)
    const [entry, ...rest] = refusedEntries()
    assert.equal(rest.length, 0)
    assert.deepEqual([entry?.id, entry?.kind, entry?.message, entry?.member, entry?.participant, entry?.refusedBecause], [`f-${ID}`, 'refused', ID, 'owner', 'SWE1', 'signature'])
    assert.equal(readMessage(dir(), ID)?.refusedBecause, entry?.refusedBecause)
    assert.equal(JSON.stringify(readFeed(dir())).includes(SECRET), false)
    assert.equal(entry !== undefined && 'text' in entry, false)
  })

  it('has the same word as the record for each way a message is refused', () => {
    queue(w, dir(), [])
    handWritten()
    deliver()
    queue(w, dir(), [{ id: '0000000000000000000000000000000a' }])
    writeDefinition(dir(), 4, w.signedDefinition({ ...w.definition, version: 4, revoked: [w.device.publicKey] }))
    deliver()
    const entries = refusedEntries()
    assert.deepEqual(entries.map((entry) => entry.refusedBecause), ['malformed', 'device'])
    for (const entry of entries) assert.equal(entry.refusedBecause, readMessage(dir(), entry.message ?? '')?.refusedBecause)
    for (const entry of entries) assert.match(entry.refusedBecause ?? '', /^[a-z]{1,32}$/)
  })

  it('is written once: the next delivery does not write it again', () => {
    queue(w, dir(), [])
    handWritten()
    deliver()
    deliver()
    assert.equal(refusedEntries().length, 1)
  })

  it('is not written for a delivered message or an expired one', () => {
    queue(w, dir())
    assert.notEqual(deliver(), null)
    queue(w, dir(), [{ id: '0000000000000000000000000000000b' }])
    assert.equal(deliver(new Date(Date.parse(AT) + 3_600_000)), null)
    assert.deepEqual(readFeed(dir()).map((entry) => entry.kind), ['delivered', 'expired'])
  })

  it('is not written for a record whose member is not an id: the node would drop the whole feed for it', () => {
    queue(w, dir(), [])
    handWritten({ by: 'Not An Id!' })
    assert.equal(deliver(), null)
    assert.equal(readMessage(dir(), ID)?.state, 'refused')
    assert.equal(refusedEntries().length, 0)
  })
})

describe('the words of a refused entry, as the node reads them', () => {
  it('a reason is one word of 1 to 32 letters a-z, and nothing else is kept', () => {
    for (const word of ['signature', 'device', 'custody', 'owner', 'definition', 'malformed', 'participant', 'a', 'a'.repeat(32)]) assert.equal(isReasonWord(word), true, word)
    for (const text of ['', 'a'.repeat(33), 'Signature', 'two words', 'sign-ature', 'sig1', 'it failed: rm -rf']) assert.equal(isReasonWord(text), false, text)
  })

  it('a member is an id: lowercase letters, digits and -, at most 40, not starting with -', () => {
    for (const id of ['owner', 'a', 'a-b', '0a', 'a'.repeat(40)]) assert.equal(isMemberId(id), true, id)
    for (const id of ['', '-a', 'A', 'a b', 'a_b', 'a'.repeat(41), 'Not An Id!', 7, null, undefined]) assert.equal(isMemberId(id), false, String(id))
  })
})
