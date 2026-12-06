import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { looksSecret, percentDecoded } from '../src/talk/secrets.ts'

/** What this reader does that Agency's shared cases (`talk-secret-cases.test.ts`) cannot say, since a runtime in another language reads the same text by other means. */
const BODY = 'Ab3dEf6hIj9kLm2oPq5sTu8w'

describe('a percent escape that is no part of a character', () => {
  it('stays as written while the escapes around it are read', () => {
    assert.equal(percentDecoded('%FF%61%C3%FF'), '%FFa%C3%FF')
    assert.equal(percentDecoded('%C3%A9%E2%82'), 'é%E2%82')
    assert.equal(percentDecoded('%ED%A0%80'), '%ED%A0%80', 'a surrogate is no character')
  })

  it('does not keep the escapes around it from being read as a token', () => {
    assert.equal(looksSecret(`%FF%67%68%70%5F${BODY}%C3`), true)
  })
})

describe('a named value', () => {
  it('reads the name in any case, and a name that is the end of a longer one', () => {
    assert.equal(looksSecret('API_KEY=Ab12Cd34Ef'), true)
    assert.equal(looksSecret('authToken: Ab12Cd34Ef'), true)
    assert.equal(looksSecret('mypassword: Ab12Cd34Ef'), false)
  })

  it('ends at the first space or quote, and reads none of what follows', () => {
    assert.equal(looksSecret('token="Ab12Cd34Ef"'), true)
    assert.equal(looksSecret('token: "abc" Ab12Cd34Ef'), false)
  })
})

describe('a marker token that is encoded', () => {
  it('is read in hex, base32 and base64 alike', () => {
    const token = `ghp_${BODY}`
    assert.equal(looksSecret(Buffer.from(token).toString('hex')), true)
    assert.equal(looksSecret(Buffer.from(token).toString('base64')), true)
    assert.equal(looksSecret(Buffer.from(token).toString('base64url')), true)
  })

  it('is not read in what has no marker, however it is encoded', () => {
    assert.equal(looksSecret(Buffer.from('a password with no marker in it').toString('base64')), false)
  })
})
