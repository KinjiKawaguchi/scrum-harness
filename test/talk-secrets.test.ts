import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { looksSecret, withoutBreaks } from '../src/talk/secrets.ts'

const GITHUB = `ghp_${'a1B2'.repeat(6)}`
const ANTHROPIC = 'sk-ant-api03-AbCdEf1234567890'
const AWS = 'AKIAABCDEFGHIJKLMNOP'
const SLACK = 'xoxb-1234567890-abcdefghij'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r'
const KEY = Buffer.alloc(32, 9).toString('base64')

/** The text with a break put after every `every` characters. */
const broken = (text: string, piece: string, every = 4): string => text.replace(new RegExp(`(.{${every}})`, 'g'), `$1${piece}`)

describe('a secret that is split, spaced out or broken with invisible characters is held', () => {
  it('reads the text without whitespace and without characters that show nothing', () => {
    assert.equal(withoutBreaks('a b\tc\nd​e‍f⁠g﻿h­i'), 'abcdefghi')
  })

  for (const [name, secret] of [['a GitHub token', GITHUB], ['an Anthropic key', ANTHROPIC], ['an AWS key id', AWS], ['a Slack token', SLACK], ['a JSON web token', JWT]] as const) {
    it(`${name}: spaces, line breaks, zero-width characters and a mix of them do not hide it`, () => {
      assert.equal(looksSecret(secret), true)
      for (const piece of [' ', '\n', '\t', '​', '⁠', ' \n ', '​ ']) assert.equal(looksSecret(`here it is: ${broken(secret, piece)} done`), true, JSON.stringify(piece))
      assert.equal(looksSecret(secret.split('').join(' ')), true)
    })
  }

  it('a private key block with its words spaced out, and an AWS secret key next to its name split over lines', () => {
    assert.equal(looksSecret('-----BEGIN  RSA \n PRIVATE​ KEY-----'), true)
    assert.equal(looksSecret('aws_secret_access_key = wJalrXUtnF\nEMI/K7MDENG/bPxRf\niCYEXAMPLEKEY'), true)
  })

  it('an Agency key split over lines is held when the reply names where such a key is kept, and not otherwise', () => {
    const split = `${KEY.slice(0, 11)}\n${KEY.slice(11, 22)} ${KEY.slice(22)}`
    assert.equal(looksSecret(`account.key holds:\n${split}`), true)
    assert.equal(looksSecret(`the build output was ${split}`), false)
  })

  it('does not hold prose that happens to run together without its breaks', () => {
    for (const text of [
      'Bearer tokens are described in docs/auth.md section 3 and the other sections',
      'The page is high priority and the key idea is to keep it small, as AKIA is only a prefix',
      'We should g h p the file and move on to the next ticket, which is PR 12',
      'The sign-in page is done and PR 12 is open and merged to main today by the team',
    ]) assert.equal(looksSecret(text), false, text)
  })
})

describe('a long run of base64 or hex is held', () => {
  const longBase64 = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37 + 11) % 256)).toString('base64')
  const urlSafe = longBase64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  it('holds a base64 secret that matches no pattern, the usual and the URL-safe alphabet, with or without padding, inside a sentence', () => {
    assert.ok(longBase64.length >= 48 && /[0-9]/.test(longBase64) && /[a-z]/.test(longBase64) && /[A-Z]/.test(longBase64))
    for (const text of [longBase64, urlSafe, `the value is ${longBase64} and that is all`, `x=${Buffer.from(GITHUB + 'padding-padding').toString('base64')}`]) assert.equal(looksSecret(text), true, text)
  })

  it('holds a hex run longer than a SHA-256 digest', () => {
    assert.equal(looksSecret('ab12'.repeat(24)), true)
    assert.equal(looksSecret(`key: ${'0123456789abcdef'.repeat(8)}`), true)
  })

  it('lets through what is not a secret: digests and commit ids, a digest that names itself, a path, a URL, a name, a sentence', () => {
    const sri = Buffer.alloc(64, 7).toString('base64')
    for (const text of [
      `commit ${'a'.repeat(40)} is on main`,
      `sha256 ${'b1'.repeat(32)} of the build`,
      `"integrity": "sha512-${sri}"`,
      `"integrity": "sha384-${Buffer.alloc(48, 5).toString('base64')}"`,
      `"integrity": "sha256-${Buffer.alloc(32, 6).toString('base64')}"`,
      'see https://github.com/acme/app-server/pull/259 and https://github.com/acme/app-server/blob/main/src/a/b/c.ts',
      'src/agency-runtime/write-store.ts and src/talk/agent-deliver.ts',
      'the branch feat-a-very-long-branch-name-that-goes-on-and-on-and-on-forever is open',
      'The sign-in page is done and PR 12 is open and merged to main today by the team',
      'a'.repeat(60),
      'Abc'.repeat(20),
      'A1B2'.repeat(15),
      'src/Agency1/Runtime/Write2/Store/handle3/Talk4/reply5/more6/x7/done',
    ]) assert.equal(looksSecret(text), false, text)
  })
})

describe('a secret across breaks, a label that is no exemption, and a key in hex', () => {
  const secretBase64 = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37 + 11) % 256)).toString('base64')
  const varied = (length: number): string => Buffer.from(Array.from({ length }, (_, i) => (i * 37 + 11) % 256)).toString('base64')
  const pieces = (text: string, size: number, joint: string): string => (text.match(new RegExp(`.{1,${size}}`, 'g')) ?? []).join(joint)

  it('holds an encoded secret broken into lines, words or invisible characters, when the pieces are long', () => {
    for (const joint of ['\n', ' ', '\t', '\u200b', ' \n ', '\u2060 ']) assert.equal(looksSecret(`value:\n${pieces(secretBase64, 16, joint)}\nthat is all`), true, JSON.stringify(joint))
    assert.equal(looksSecret(pieces('ab12'.repeat(24), 24, '\n')), true)
    assert.equal(looksSecret(pieces('ab12'.repeat(24), 24, ' ')), true)
  })

  it('does not join what is prose: short words, words with punctuation, a list of long words with no digit or capital in the run', () => {
    for (const text of [
      'The sign-in page is done and PR 12 is open and merged to main today by the team, with Alice and Bob reviewing',
      'implementation configuration documentation requirements infrastructure authentication authorization',
      'Implementation Configuration Documentation Requirements Infrastructure Authentication Authorization',
      'see src/agency-runtime/write-store.ts, src/talk/agent-deliver.ts and test/write-id.test.ts for the rest',
    ]) assert.equal(looksSecret(text), false, text)
  })

  it('a label next to a long run is no exemption: hash, checksum, digest, sha256 and integrity do not let it through', () => {
    for (const label of ['hash', 'checksum', 'digest', 'sha256', 'integrity', 'the digest is', 'sha512', 'sha-512']) {
      assert.equal(looksSecret(`${label}: ${secretBase64}`), true, label)
      assert.equal(looksSecret(`${label} ${varied(64)}`), true, label)
    }
  })

  it('lets through only an integrity string of exactly the form a lock file writes', () => {
    const sha512 = varied(64)
    assert.ok(/[0-9]/.test(sha512) && /[a-z]/.test(sha512) && /[A-Z]/.test(sha512))
    assert.equal(looksSecret(`sha512-${sha512}`), false)
    assert.equal(looksSecret(`sha384-${varied(48)}`), false)
    assert.equal(looksSecret(`sha256-${varied(32)}`), false)
    assert.equal(looksSecret(`sha512-${sha512.slice(0, -4)}==`), true)
    assert.equal(looksSecret(`sha512-${sha512.slice(0, -2)}AAAA==`), true)
    assert.equal(looksSecret(`sha384-${varied(48)}0`), true)
    assert.equal(looksSecret(`sha256-${varied(32).slice(0, -1)}AAAA=`), true)
  })

  it('holds a key in hex (the 32 bytes of an Agency key) on the conditions of its base64 form: a word that names it, or a place it is kept', () => {
    const hex = Buffer.alloc(32, 9).toString('hex')
    for (const text of [`seed: ${hex}`, `the signing key is ${hex}`, `private key ${hex}`, `secret=${hex}`, `account.key holds ${hex}`, `cat ~/node/root-keys/acme.key\n${hex}`, `security find-generic-password -s agency -w\n${hex}`, `account.key was rotated; the digest of the backup is ${hex}`, `account.key:\n${pieces(hex, 16, '\n')}`]) {
      assert.equal(looksSecret(text), true, text)
    }
  })

  it('does not hold a 64-hex digest or id that names no key and no place', () => {
    const hex = Buffer.alloc(32, 9).toString('hex')
    for (const text of [hex, `sha256 ${hex} of the build`, `sha256sum of the build:\n${hex}`, `the secret integrity: sha256-${hex}`, `secret sauce hash ${hex}`, `the checksum is ${hex}`, `commit ${'a'.repeat(40)} is on main`]) {
      assert.equal(looksSecret(text), false, text)
    }
  })
})

describe('looksSecret gives the same answer however often it is asked', () => {
  it('for each rule: a text that is held is held every time, and one that is not is never', () => {
    const varied = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37 + 11) % 256)).toString('base64')
    const held = [GITHUB, JWT, `bearer abcdEFGH1234ijklMNOP5678`, `seed: ${Buffer.alloc(32, 9).toString('base64')}`, `seed: ${Buffer.alloc(32, 9).toString('hex')}`, 'ab12'.repeat(30), varied, `${varied.slice(0, 20)}\n${varied.slice(20)}`, broken(GITHUB, ' ')]
    const free = ['The sign-in page is done; PR #12 is open.', 'a'.repeat(60), `commit ${'a'.repeat(40)} is on main`]
    for (let round = 0; round < 4; round += 1) {
      for (const text of held) assert.equal(looksSecret(text), true, `${round}: ${text}`)
      for (const text of free) assert.equal(looksSecret(text), false, `${round}: ${text}`)
    }
  })
})

