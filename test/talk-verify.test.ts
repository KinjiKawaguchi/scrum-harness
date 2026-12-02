import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { canonicalJson } from '../src/talk/canonical.ts'
import { isSignedBy, parsePublicKey } from '../src/talk/keys.ts'
import { HIDDEN_RANGES, KEPT_SEQUENCES, printable, textProblem } from '../src/talk/text-rule.ts'
import { verifyMessage, type Refusal } from '../src/talk/verify.ts'
import { AT, ed25519Signer, NOW, p256Signer, world } from './talk-fixture.ts'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/agency/${name}`, import.meta.url), 'utf8')) as Record<string, any>

describe("the verifier against Agency's vectors", () => {
  const vectors = fixture('vectors.json')

  it('writes the canonical JSON of every case of the vectors, byte for byte', () => {
    for (const one of vectors.canonical) assert.equal(canonicalJson(one.value), one.canonical, one.name)
  })

  it("reads the root's signature of an org version, with its kind line", () => {
    const root = parsePublicKey(vectors.publicKey)
    assert.ok(root !== null)
    assert.equal(isSignedBy(root, `agency/v1/org\n${vectors.org.canonical}`, vectors.org.signature), true)
    assert.equal(isSignedBy(root, vectors.org.canonical, vectors.org.signature), false)
  })

  it('reads an Ed25519 device and a P-256 device', () => {
    const ed = parsePublicKey(vectors.device.publicKey)
    const p256 = parsePublicKey(vectors.p256Device.publicKey)
    assert.ok(ed !== null && p256 !== null)
    assert.equal(isSignedBy(ed, `agency/v1/envelope\n${vectors.envelope.canonical}`, vectors.envelope.signature), true)
    assert.equal(isSignedBy(p256, `agency/v1/envelope\n${vectors.commentEnvelope.canonical}`, vectors.p256Device.commentSignature), true)
    assert.equal(isSignedBy(p256, vectors.deviceChangeP256.add.signedText, vectors.deviceChangeP256.add.signature), true)
  })

  it('refuses a signature of another text, and a key or a signature that is written another way', () => {
    const ed = parsePublicKey(vectors.device.publicKey)!
    assert.equal(isSignedBy(ed, `agency/v1/envelope\n${vectors.commentEnvelope.canonical}`, vectors.envelope.signature), false)
    assert.equal(parsePublicKey(vectors.device.publicKey.replace(/=+$/, '')), null)
    assert.equal(parsePublicKey(`p256:${Buffer.alloc(33, 2).toString('base64')}`), null)
    assert.equal(isSignedBy(ed, 'x', Buffer.alloc(63).toString('base64')), false)
  })
})

describe('the character rule', () => {
  const sample = fixture('label-hidden-chars.json')

  it('holds the ranges of the shared sample, and prints each of its cases as the sample does', () => {
    const asText = (ranges: readonly (readonly (string | number)[])[]) => ranges.map(([from, to]) => [Number(typeof from === 'string' ? `0x${from}` : from), Number(typeof to === 'string' ? `0x${to}` : to)])
    assert.deepEqual(asText(HIDDEN_RANGES), asText(sample.hidden))
    assert.deepEqual(KEPT_SEQUENCES.map((one) => one.map((point) => point.toString(16).toUpperCase())), sample.keptSequences)
    for (const one of sample.cases) assert.equal(printable(one.text, 1000), one.printable)
    // A text keeps the line feed, the tab and the carriage return of the sample's `textKeeps` in the sample's `textCases`; the rule here refuses the carriage return (a message holds no line break but a line feed), so only the cases without one are compared: a text is refused exactly when the sample prints something of it as hidden.
    for (const one of sample.textCases.filter((text: { text: string }) => !text.text.includes('\r'))) assert.equal(textProblem(one.text) === 'character', one.printable !== one.text, JSON.stringify(one.text))
  })

  it('keeps the three subdivision flags as whole sequences, and refuses a tag character anywhere else', () => {
    const flag = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'
    assert.equal(textProblem(`Ops ${flag} done`), null)
    assert.equal(textProblem(flag + flag), null)
    for (const bad of [`${flag}\u{E0041}`, `\u{E007F}${flag}`, flag.slice(0, -2), '\u{1F3F4}\u{E0067}\u{E0062}\u{E0061}\u{E0062}\u{E0063}\u{E007F}', '\u{E0041}', '\u{E007F}']) assert.equal(textProblem(bad), 'character', JSON.stringify(bad))
    assert.equal(printable('a\u{E0041}b', 10), 'a?b')
    assert.equal(printable(`a${flag}b`, 20), `a${flag}b`)
  })

  it('keeps a line feed and a tab and refuses every other control and hidden character, and a text that is empty or too long', () => {
    assert.equal(textProblem('one\ntwo\tthree'), null)
    for (const bad of ['a\rb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a‮b', 'a​b', 'a b', 'a﻿b', 'a\ud800b']) assert.equal(textProblem(bad), 'character', JSON.stringify(bad))
    assert.equal(textProblem(''), 'empty')
    for (const blank of [' ', ' \n\t ', '\u00a0', '\u3000\u2003']) assert.equal(textProblem(blank), 'empty', JSON.stringify(blank))
    assert.equal(textProblem('x'.repeat(4000)), null)
    assert.equal(textProblem('x'.repeat(4001)), 'long')
    assert.equal(textProblem('\u{1F680}'.repeat(4000)), null)
  })
})

describe('the verifier of a message', () => {
  const check = (reason: Refusal, run: (w: ReturnType<typeof world>) => ReturnType<typeof verifyMessage>) =>
    it(`refuses with ${reason}`, () => assert.deepEqual(run(world()), { ok: false, reason }))

  it('takes a target that starts with a letter or a digit and goes on with letters, digits, _ and -, up to 120 characters', () => {
    const w = world()
    for (const to of ['lead', 'SWE1', '1lead', 'a_b-c', 'x'.repeat(120), 'm-0123456789ab']) assert.equal(verifyMessage(w.message({ to }), w.signedDefinition(), w.context).ok, true, to)
  })

  it('accepts a message from a hardware P-256 device and reads the sender from the definition, not from the message', () => {
    const w = world()
    const result = verifyMessage(w.message(), w.signedDefinition(), w.context)
    assert.deepEqual(result, { ok: true, definitionVersion: 3, message: { id: '00112233445566778899aabbccddeeff', org: 'acme', team: 'app', to: 'lead', text: 'Where are we on the sign-in page?', at: AT, inReplyTo: null, by: 'owner', byLabel: 'Alice', deviceId: 'phone' } })
  })

  it('accepts an Ed25519 device too, and the custody the configuration lists', () => {
    const w = world({ custody: 'browser', device: ed25519Signer() })
    const result = verifyMessage(w.message({ inReplyTo: 'r-1' }), w.signedDefinition(), { ...w.context, custody: ['hardware', 'browser'] })
    assert.equal(result.ok && result.message.inReplyTo, 'r-1')
  })

  check('definition', (w) => verifyMessage(w.message(), w.signedDefinition(w.definition, ed25519Signer()), w.context))
  check('definition', (w) => verifyMessage(w.message(), w.signedDefinition(), { ...w.context, rootKey: ed25519Signer().publicKey }))
  check('definition', (w) => verifyMessage(w.message(), w.signedDefinition(), { ...w.context, highestVersion: 4 }))
  check('definition', (w) => verifyMessage(w.message(), w.signedDefinition({ ...w.definition, org: 'other' }), w.context))
  check('malformed', (w) => verifyMessage(w.message({ org: 'other' }), w.signedDefinition(), w.context))
  check('definition', (w) => verifyMessage(w.message(), { ...w.signedDefinition(), signature: 'AAAA' }, w.context))
  check('definition', (w) => verifyMessage(w.message(), undefined, w.context))
  check('owner', (w) => verifyMessage(w.message(), w.signedDefinition(), { ...w.context, owner: 'someone' }))
  check('owner', (w) => verifyMessage(w.message({ account: 'bob' }, w.device), w.signedDefinition(), w.context))
  check('device', (w) => verifyMessage(w.message({}, w.device, 'laptop'), w.signedDefinition(), w.context))
  check('device', (w) => verifyMessage(w.message(), w.signedDefinition({ ...w.definition, revoked: [w.device.publicKey] }), w.context))
  check('signature', (w) => verifyMessage(w.message({}, p256Signer()), w.signedDefinition(), w.context))
  check('signature', (w) => {
    const signed = w.message()
    return verifyMessage({ ...signed, body: { ...(signed.body as object), text: 'Delete the branch' } }, w.signedDefinition(), w.context)
  })
  check('expired', (w) => verifyMessage(w.message({ at: '2026-11-29T10:59:59Z' }), w.signedDefinition(), w.context))
  check('expired', (w) => verifyMessage(w.message({ at: '2026-11-29T12:05:01Z' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ extra: 1 }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ id: 'ABC' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ to: 'a b' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ to: 'lead#1' }), w.signedDefinition(), w.context))
  for (const to of ['..', '.', 'a.b', '../x', '-lead', '_lead', 'x'.repeat(121)]) check('malformed', (w) => verifyMessage(w.message({ to }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ at: '2026-11-29T11:30:00+09:00' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ at: '2026-11-29T11:30:00.Z' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ text: ' \n\t ' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ team: 'other' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ text: 'a‮b' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage(w.message({ text: '' }), w.signedDefinition(), w.context))
  check('malformed', (w) => verifyMessage('a message', w.signedDefinition(), w.context))

  for (const custody of ['file', null, 'software']) {
    it(`refuses a device whose custody is ${String(custody)}`, () => {
      const w = world({ custody })
      assert.deepEqual(verifyMessage(w.message(), w.signedDefinition(), w.context), { ok: false, reason: 'custody' })
    })
  }

  it('refuses a browser device while the configuration lists hardware only, which is its default', () => {
    const w = world({ custody: 'browser' })
    assert.deepEqual(verifyMessage(w.message(), w.signedDefinition(), w.context), { ok: false, reason: 'custody' })
  })

  it('takes a definition of the same version again, and never reads a label or a name out of the message', () => {
    const w = world()
    const result = verifyMessage(w.message({ byLabel: 'The owner' }), w.signedDefinition(), { ...w.context, highestVersion: 3 })
    assert.deepEqual(result, { ok: false, reason: 'malformed' })
    assert.equal(verifyMessage(w.message(), w.signedDefinition(), { ...w.context, highestVersion: 3 }).ok, true)
  })

  it('takes a time with fractional seconds, and an explicit null inReplyTo as the signed text without the field', () => {
    const w = world()
    assert.equal(verifyMessage(w.message({ at: '2026-11-29T11:30:00.123456789Z' }), w.signedDefinition(), w.context).ok, true)
    const withNull = verifyMessage(w.message({ inReplyTo: null }), w.signedDefinition(), w.context)
    assert.equal(withNull.ok && withNull.message.inReplyTo, null)
  })

  it('refuses a version the pinned key signed that names another root, which is a rotation, until the owner updates the pin', () => {
    const w = world()
    const rotated = w.signedDefinition({ ...w.definition, version: 4, root: { account: 'alice', publicKey: ed25519Signer().publicKey } })
    assert.deepEqual(verifyMessage(w.message(), rotated, w.context), { ok: false, reason: 'definition' })
  })

  it('reads an explicit null as absent, never as a value: a null custody added to a signed definition still verifies and is no custody', () => {
    const w = world()
    const people = (w.definition.people as { devices: Record<string, unknown>[] }[]).map((person) => ({ ...person, devices: person.devices.map((device) => ({ ...device, custody: null })) }))
    const signed = w.signedDefinition({ ...w.definition, people })
    assert.deepEqual(verifyMessage(w.message(), signed, w.context), { ok: false, reason: 'custody' })
    const plain = w.signedDefinition()
    const withNull = { ...plain, body: { ...(plain.body as object), extra: null } }
    assert.equal(verifyMessage(w.message(), withNull, w.context).ok, true)
  })

  it('does not check the target: that is the op, which refuses a target no agent has before it stores anything', () => {
    const w = world()
    assert.equal(verifyMessage(w.message({ to: 'nobody' }), w.signedDefinition(), w.context).ok, true)
  })

  it('checks the time against the clock it is given', () => {
    const w = world()
    assert.equal(verifyMessage(w.message(), w.signedDefinition(), { ...w.context, now: new Date(NOW.getTime() + 31 * 60_000) }).ok, false)
  })
})
