import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { looksSecret } from '../src/talk/secrets.ts'

/**
 * Agency's shared cases for the rule that holds a text back as a secret (testdata/secret-texts.json of Agency, copied to test/fixtures/agency): the rule of Agency's
 * node holds an agent message by them, and this rule holds an answer to a member's message. Every case is a text and the reason it is in its list.
 */
interface Case {
  why: string
  text: string
}
const cases = JSON.parse(readFileSync(new URL('./fixtures/agency/secret-texts.json', import.meta.url), 'utf8')) as { held: Case[]; notHeld: Case[] }

describe("Agency's shared cases of a text that holds a secret", () => {
  it('has cases of both kinds, each with a reason', () => {
    assert.ok(cases.held.length > 0 && cases.notHeld.length > 0)
    for (const one of [...cases.held, ...cases.notHeld]) assert.ok(one.why.length > 0 && typeof one.text === 'string', JSON.stringify(one))
  })

  for (const one of cases.held) it(`holds: ${one.why}`, () => assert.equal(looksSecret(one.text), true))
  for (const one of cases.notHeld) it(`lets through: ${one.why}`, () => assert.equal(looksSecret(one.text), false))
})
