import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { looksSecret, percentDecoded } from '../src/talk/secrets.ts'
import { escapesDecoded } from '../src/talk/secret-escapes.ts'
import { LOOKALIKES, shown } from '../src/talk/secret-lookalikes.ts'

const VALUE = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4'
const GITHUB = `ghp_${VALUE}`
const percent = (text: string): string => [...Buffer.from(text)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')
const groups = (value: string, size: number, between: string): string => (value.match(new RegExp(`.{1,${size}}`, 'g')) ?? []).join(between)

describe('a token whose groups are kept apart by signs', () => {
  it('is held across any signs, up to 3 together', () => {
    for (const between of ['/', '\\', '()', '[] ', '\u00B7', '\u2014', '\u3001', '#*&']) assert.equal(looksSecret(`ghp_${groups(VALUE, 4, between)}`), true, JSON.stringify(between))
  })

  it('is not held across 4 signs together, nor with fewer than 20 characters, nor without a digit or a capital', () => {
    assert.equal(looksSecret(`ghp_${groups(VALUE, 4, '#*&%')}`), false)
    assert.equal(looksSecret(`ghp_${groups(VALUE.slice(0, 19), 4, '/')}`), false)
    assert.equal(looksSecret(`ghp_${groups(VALUE.slice(0, 20), 4, '/')}`), true)
    assert.equal(looksSecret(`ghp_${groups('abcdefghijklmnopqrstuvwxyz', 4, '/')}`), false)
  })

  it('does not hold a start that is followed by a sign and prose of small letters, though prose with a capital in it is held', () => {
    assert.equal(looksSecret('see sk-ant- (the start of a key) and read the documentation of the console for the rest'), false)
    assert.equal(looksSecret('see ghp_/(the rest of the line is small letters and prose only, nothing else to read)'), false)
    assert.equal(looksSecret('see ghp_/(the rest of the line is small letters and GitHub prose, nothing else to read)'), true)
  })
})

describe('a token written with escapes', () => {
  it('is held when it is percent-encoded up to three times, and not four', () => {
    const once = percent(GITHUB)
    const twice = percent(once)
    const thrice = percent(twice)
    for (const text of [once, twice, thrice]) assert.equal(looksSecret(text), true)
    assert.equal(looksSecret(percent(thrice)), false)
  })

  it('is held when its underscore is a JSON, hex or HTML escape', () => {
    for (const underscore of ['\\u005F', '\\x5F', '&#95;', '&#x5F;', '&#X5f;', '&lowbar;', '&UnderBar;']) assert.equal(looksSecret(`ghp${underscore}${VALUE}`), true, underscore)
  })

  it('reads a surrogate pair as one character, and leaves a lone high surrogate as written while the escape after it is read', () => {
    assert.equal(escapesDecoded('\\uD835\\uDC20'), '\u{1D420}')
    assert.equal(escapesDecoded('\\uD835g'), '\\uD835g')
    assert.equal(escapesDecoded('\\uD835\\u0067'), '\\uD835g')
    assert.equal(looksSecret(`\\uD835\\uDC20hp_${VALUE}`), true)
    assert.equal(looksSecret(`\\uD835\\u0067hp_${VALUE}`), true)
  })

  it('leaves an escape that stands for no character as it was written', () => {
    for (const text of ['&#xD800;', '&#1114112;', '&#99999999;', '&nosuch;', '\\u12', '\\xZZ', '&amp', '\\uDC00', '\\uDC00\\uDC00', '\\uDBFF']) assert.equal(escapesDecoded(text), text, text)
    assert.equal(escapesDecoded('&#1000000;'), String.fromCodePoint(1000000))
    assert.equal(escapesDecoded('&amp; &lt;&#65;&#x42;\\x43\\u0044'), '& <ABCD')
  })

  it('holds a token whose escapes have one that stands for no character among them, which is read as taken out', () => {
    const key = 'AKIAIOSFODNN7EXAMPLQ'
    const each = (text: string, escape: (one: string) => string): string[] => [...text].map(escape)
    const percents = each(key, percent)
    const units = each(key, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, '0')}`)
    const references = each(key, (one) => `&#${one.charCodeAt(0)};`)
    const among = (escapes: string[], none: string): string => [...escapes.slice(0, 8), none, ...escapes.slice(8)].join('')
    for (const none of ['%FF', '%C3', '%C0%AF', '%ED%A0%80', '%F5%80%80%80']) assert.equal(looksSecret(among(percents, none)), true, none)
    for (const none of ['\\uD800', '\\uDFFF', '\\u{110000}']) assert.equal(looksSecret(among(units, none)), true, none)
    for (const none of ['&#xD800;', '&#1114112;']) assert.equal(looksSecret(among(references, none)), true, none)
    assert.equal(looksSecret([...references.slice(0, 2), '&#0;', ...references.slice(2)].join('')), true, 'a NUL in the start')
    assert.equal(escapesDecoded('a\\uD800b\\u{110000}c&#xDFFF;d', true), 'abcd')
    assert.equal(escapesDecoded('\\uD835\\u0067', true), 'g')
    assert.equal(percentDecoded('%61%FF%62%C3', true), 'ab')
  })

  it('reads a control character as one that shows nothing', () => {
    for (const control of ['\u0000', '\u0007', '\u001B', '\u007F', '\u0085', '\u009F']) assert.equal(looksSecret(`AK${control}IAIOSFODNN7EXAMPLQ`), true, JSON.stringify(control))
  })

  it('does not hold prose for having an escape in it', () => {
    assert.equal(looksSecret('Tom &amp; Jerry wrote \\u0041 and \\x41 in the JSON, and &lt;b&gt; in the page, 100%25 sure'), false)
  })
})

describe('letters that look Latin', () => {
  it('are read as the Latin letter they look like, after NFKC, with what shows nothing taken out', () => {
    assert.equal(shown('\u04BB\u0410\u0391\u2013\u2212'), 'hAA--')
    assert.equal(shown('\uFF27\u04BB\u200Bp'), 'Ghp')
  })

  it('make a token whose start uses them a token', () => {
    assert.equal(looksSecret(`g\u04BBp_${VALUE}`), true)
    assert.equal(looksSecret(`\u0261\u04BBp_${VALUE}`), true)
    assert.equal(looksSecret('\u0391KIA' + 'ABCDEFGHIJKLMNOP'), true)
    assert.equal(looksSecret('sk\u2013ant\u2013api03-AbCdEf1234567890'), true)
  })

  it('are the 92 characters of Agency\'s table, each read as one Latin letter or a hyphen', () => {
    assert.equal(LOOKALIKES.size, 92)
    for (const latin of LOOKALIKES.values()) assert.match(latin, /^[A-Za-z-]$/)
    assert.equal([...LOOKALIKES.values()].filter((one) => one === '-').length, 6)
  })

  it('leave a text of another script alone', () => {
    assert.equal(looksSecret('\u041F\u0440\u0438\u0432\u0435\u0442, \u043C\u0438\u0440: \u0421\u0435\u0433\u043E\u0434\u043D\u044F \u0445\u043E\u0440\u043E\u0448\u0430\u044F \u043F\u043E\u0433\u043E\u0434\u0430'), false)
  })
})

describe('a URL with a user and a password', () => {
  it('is held, with or without a user', () => {
    for (const url of ['1a://alice:s3cret@example.test', 'https://alice:s3cret@example.test/path', 'postgres://:s3cret1@db.test:5432/app', 'git+ssh://bob:x:y@host.test']) assert.equal(looksSecret(url), true, url)
  })

  it('is let through when its user and password are both words an example is written with, and held when only one is', () => {
    for (const url of ['postgres://user:pass@db.example/app', 'https://a:b@example.com/', 'postgres://:pw@db.test:5432/app']) assert.equal(looksSecret(url), false, url)
    for (const url of ['https://user:s3cret1@example.test/', 'https://alice9:pass@example.test/']) assert.equal(looksSecret(url), true, url)
  })

  it('is not held when the user has no password, when there is no scheme, or when the sign is far from the host', () => {
    for (const url of ['https://alice:@example.test/', '12://alice:s3cret@example.test', 'ssh://git@github.test/org/repo.git', 'alice:s3cret@example.test', 'https://example.test:8080/a/b@c', 'mail to alice@example.test or see https://example.test/'])
      assert.equal(looksSecret(url), false, url)
  })
})

describe('a token read across signs', () => {
  it('starts at a word\'s edge, and an AWS key id has 16 characters and no more', () => {
    assert.equal(looksSecret('key AKIA_ABCD_EFGH_IJKL_MNOP'), true)
    assert.equal(looksSecret('MAX_BLAKIA_ABCD_EFGH_IJKL_MNOP'), false)
    assert.equal(looksSecret('AKIA_ABCD_EFGH_IJKL_MNOP_Q'), false)
  })
})
