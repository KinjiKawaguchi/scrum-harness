import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, type Config } from '../src/config.ts'
import { config as base } from './helpers.ts'
import { parseMergeNotice } from '../src/notices/config.ts'
import { noticeLine, ownerOf, parseGaveUp, pendingNotices, REASON_LIMIT, type CommentView, type OpenPullView } from '../src/notices/gave-up.ts'

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const config = { logins: ['merge-bot'], ids: [] as number[], label: 'merge-ready' }
const members = ['alice', 'bob']
const pull = (over: Partial<OpenPullView> = {}): OpenPullView => ({ repo: 'acme/app', number: 7, body: 'Owner of this change: alice\n\nWhy', labels: ['area:web'], headSha: SHA, isSameRepo: true, ...over })
const comment = (over: Partial<CommentView> = {}): CommentView => ({ id: 1, repo: 'acme/app', number: 7, author: 'merge-bot', authorId: 100, body: `Merge train: gave up at ${SHA.slice(0, 8)}: checks failed`, createdAt: '2026-12-07T01:00:00Z', ...over })

describe('the first line of a gave-up comment', () => {
  it('reads the commit and the reason of exactly that line, and nothing from the lines after it', () => {
    assert.deepEqual(parseGaveUp(`Merge train: gave up at ${SHA}: the check "build" failed\nmore text`), { sha: SHA, reason: 'the check build failed', owner: null })
    assert.deepEqual(parseGaveUp('Merge train: gave up at abcdef01: x\r\nmore'), { sha: 'abcdef01', reason: 'x', owner: null })
    assert.equal(parseGaveUp(`intro\nMerge train: gave up at abcdef01: x`), null)
  })

  it('property: a first line that is not exactly the notice is not one', () => {
    const wrong = [
      'merge train: gave up at abcdef01: x',
      'Merge train: gave up at abcdef0: x',
      `Merge train: gave up at ${SHA}0: x`,
      'Merge train: gave up at ABCDEF01: x',
      'Merge train: gave up at abcdef0g: x',
      'Merge train: gave up at abcdef01:x',
      'Merge train: gave up at abcdef01: ',
      'Merge train: gave up at abcdef01',
      ' Merge train: gave up at abcdef01: x',
      'Merge train: gave up on abcdef01: x',
      'Merge train gave up at abcdef01: x',
      '',
    ]
    for (const body of wrong) assert.equal(parseGaveUp(body), null, JSON.stringify(body))
  })

  it('property: a commit of 8 to 40 hex characters is read, and one of any other length is not', () => {
    for (let length = 1; length <= 45; length++) {
      const read = parseGaveUp(`Merge train: gave up at ${'a1b2c3d4e5'.repeat(5).slice(0, length)}: x`)
      assert.equal(read !== null, length >= 8 && length <= 40, `length ${length}`)
    }
  })

  it('keeps in the reason only letters and digits of ASCII, spaces and .,:;()#/_-, trimmed, at most 200 characters, and reads an empty one as a fixed phrase', () => {
    assert.equal(parseGaveUp('Merge train: gave up at abcdef01: a\u0007b\u200bc\u202ed  ')?.reason, 'abcd')
    assert.equal(parseGaveUp('Merge train: gave up at abcdef01: <b>"x" `y` [z](http://a.b) $(c) {d} | e & f \\ g\u00e9\u3042')?.reason, 'bx y z(http://a.b) (c) d  e  f  g')
    assert.equal(parseGaveUp(`Merge train: gave up at abcdef01: ${'x'.repeat(500)}`)?.reason.length, REASON_LIMIT)
    assert.equal(parseGaveUp(`Merge train: gave up at abcdef01: ${'\u{1F600}'.repeat(300)}`)?.reason, 'see the pull request')
    assert.equal(parseGaveUp('Merge train: gave up at abcdef01: \u200b\u0007 ')?.reason, 'see the pull request')
    assert.equal(parseGaveUp(`Merge train: gave up at abcdef01:      ${'x'.repeat(300)}`)?.reason, 'x'.repeat(200), 'the cut counts what is left after trimming')
    assert.equal(parseGaveUp(`Merge train: gave up at abcdef01: ${'x'.repeat(199)} y`)?.reason, 'x'.repeat(199), 'a cut that ends in a space is trimmed')
  })

  it('property: whatever the line holds, the reason holds only the allowed characters and is never longer than the limit', () => {
    const everything = Array.from({ length: 700 }, (_, code) => String.fromCodePoint(code)).join('') + '\u200b\u202e\u2028\u3042\u{1F600}'
    for (let start = 0; start < everything.length; start += 7) {
      const reason = parseGaveUp(`Merge train: gave up at abcdef01: a${everything.slice(start, start + 40).replace(/[\r\n\u2028\u2029]/g, '')}z`)?.reason
      assert.match(reason ?? '', /^[A-Za-z0-9 .,:;()#/_-]{1,200}$/, JSON.stringify(everything.slice(start, start + 40)))
    }
  })

  it('reads an owner only from the end of the line, as `(owner <name>)`', () => {
    assert.deepEqual(parseGaveUp('Merge train: gave up at abcdef01: checks failed (owner alice)'), { sha: 'abcdef01', reason: 'checks failed', owner: 'alice' })
    assert.deepEqual(parseGaveUp('Merge train: gave up at abcdef01: a (b) (owner alice_b-2)'), { sha: 'abcdef01', reason: 'a (b)', owner: 'alice_b-2' })
    for (const line of ['x (owner alice) y', 'x (owner a b)', 'x (owner )', 'x (Owner alice)', 'x (owner a/b)', 'x (owner a.b)', `x (owner ${'a'.repeat(65)})`]) assert.equal(parseGaveUp(`Merge train: gave up at abcdef01: ${line}`)?.owner, null, line)
  })
})

describe('the owner line of a pull request', () => {
  it('is the name on the first line and nothing else', () => {
    assert.equal(ownerOf('Owner of this change: alice\nrest'), 'alice')
    assert.equal(ownerOf('Owner of this change: alice  \r\nrest'), 'alice')
    for (const body of ['Why\nOwner of this change: alice', 'Owner of this change: ', 'Owner of this change: alice bob', 'owner of this change: alice', 'Owner: alice', '']) assert.equal(ownerOf(body), null, JSON.stringify(body))
  })
})

describe('the notices that are pending', () => {
  it('names the pull request, the short commit, the reason and the owner, once', () => {
    const [notice, ...rest] = pendingNotices([pull()], [comment()], config, members)
    assert.deepEqual(rest, [])
    assert.deepEqual(notice, { key: 'acme/app#7@abcdef01', repo: 'acme/app', number: 7, sha: 'abcdef01', reason: 'checks failed', member: 'alice', commentId: 1 })
    assert.equal(noticeLine(notice!), '[Merge train] acme/app#7 lost merge-ready at abcdef01; the train\'s reason, quoted: "checks failed". Fix it, push, and put the label back.')
  })

  it('property: a notice is made exactly when all six conditions hold (the table of 64 cases)', () => {
    for (let bits = 0; bits < 64; bits++) {
      const [isDaemon, isOpen, isSameHead, isLabelAbsent, hasOwnerLine, isMember] = [0, 1, 2, 3, 4, 5].map((bit) => (bits >> bit) % 2 === 1)
      const pulls = isOpen ? [pull({ headSha: isSameHead ? SHA : 'f'.repeat(40), labels: isLabelAbsent ? [] : ['merge-ready'], body: hasOwnerLine ? `Owner of this change: ${isMember ? 'alice' : 'mallory'}` : 'Why' })] : []
      const made = pendingNotices(pulls, [comment({ author: isDaemon ? 'merge-bot' : 'someone' })], config, members)
      assert.equal(made.length === 1, bits === 63, `case ${bits.toString(2).padStart(6, '0')}`)
    }
  })

  it('takes the whole login without case, and leaves a login that differs in any character alone (a person is not the app of the same name)', () => {
    assert.equal(pendingNotices([pull()], [comment({ author: 'Merge-Bot' })], config, members).length, 1)
    for (const author of ['merge-bot[bot]', 'merge-bot-2', 'merge-bo', 'xmerge-bot']) assert.equal(pendingNotices([pull()], [comment({ author })], config, members).length, 0, author)
    const app = { ...config, logins: ['merge-daemon[bot]'] }
    assert.equal(pendingNotices([pull()], [comment({ author: 'merge-daemon' })], app, members).length, 0)
    assert.equal(pendingNotices([pull()], [comment({ author: 'Merge-Daemon[BOT]' })], app, members).length, 1)
  })

  it('decides by the id alone when the configuration has ids', () => {
    const withIds = { ...config, ids: [42, 43] }
    assert.equal(pendingNotices([pull()], [comment({ authorId: 42, author: 'anyone' })], withIds, members).length, 1)
    assert.equal(pendingNotices([pull()], [comment({ authorId: 100, author: 'merge-bot' })], withIds, members).length, 0, 'the login of another id is not enough')
    assert.equal(pendingNotices([pull()], [comment({ authorId: 44, author: 'merge-bot' })], withIds, members).length, 0)
  })

  it('makes no notice for a pull request from a fork, whoever the comment or the body names, and prefers the owner the comment names over the body for any other', () => {
    const fork = pull({ isSameRepo: false })
    const named = comment({ body: `Merge train: gave up at ${SHA.slice(0, 8)}: checks failed (owner bob)` })
    for (const text of [comment().body, named.body, `Merge train: gave up at ${SHA.slice(0, 8)}: checks failed (owner alice)`]) assert.deepEqual(pendingNotices([fork], [comment({ body: text })], config, members), [], text)
    assert.deepEqual(pendingNotices([pull({ isSameRepo: false, body: 'Owner of this change: alice' })], [comment()], config, members), [], 'a fork that names a member in its body')
    assert.deepEqual(pendingNotices([pull({ isSameRepo: false }), pull({ number: 8 })], [named, comment({ id: 2, number: 8 })], config, members).map((notice) => notice.number), [8], 'a fork does not hide a pull request of this repository')
    assert.deepEqual(pendingNotices([pull({ body: 'Owner of this change: alice' })], [named], config, members).map((notice) => notice.member), ['bob'], 'the body is not read when the comment names the owner')
    assert.deepEqual(pendingNotices([pull({ body: 'Owner of this change: bob' })], [comment({ body: `Merge train: gave up at ${SHA.slice(0, 8)}: x (owner alice)` })], config, members).map((notice) => notice.member), ['alice'], 'a body written later does not turn the notice to someone else')
    assert.deepEqual(pendingNotices([pull({ body: 'Owner of this change: alice' })], [comment({ body: `Merge train: gave up at ${SHA.slice(0, 8)}: x (owner mallory)` })], config, members), [], 'a name the comment gives that is not a member makes nothing, and the body is not tried')
  })

  it('keeps the newest comment for a pull request and commit, and tells two commits and two repositories apart', () => {
    const older = comment({ id: 1, createdAt: '2026-12-07T01:00:00Z', body: `Merge train: gave up at ${SHA.slice(0, 8)}: old` })
    const newer = comment({ id: 2, createdAt: '2026-12-07T02:00:00Z', body: `Merge train: gave up at ${SHA.slice(0, 8)}: new` })
    assert.deepEqual(pendingNotices([pull()], [newer, older], config, members).map((notice) => notice.reason), ['new'])
    const other = pull({ repo: 'acme/web', body: 'Owner of this change: bob' })
    const made = pendingNotices([pull(), other], [comment(), comment({ id: 3, repo: 'acme/web' })], config, members)
    assert.deepEqual(made.map((notice) => `${notice.repo}:${notice.member}`).sort(), ['acme/app:alice', 'acme/web:bob'])
  })

  it('says nothing for a comment on another pull request, one that names a commit the head does not start with, or a reason that holds nothing that can be shown', () => {
    assert.equal(pendingNotices([pull()], [comment({ number: 8 })], config, members).length, 0)
    assert.equal(pendingNotices([pull()], [comment({ body: 'Merge train: gave up at 12345678: x' })], config, members).length, 0)
    assert.deepEqual(pendingNotices([pull()], [comment({ body: 'Merge train: gave up at abcdef01: \u200b' })], config, members).map((notice) => notice.reason), ['see the pull request'])
  })
})

describe('the mergeNotice section of the configuration', () => {
  it('needs a login and a label, trims, drops blank and repeated logins, and is left out when it cannot be read', () => {
    assert.deepEqual(parseMergeNotice({ logins: [' merge-bot ', '', 'merge-bot', 3], label: ' merge-ready ' }), { logins: ['merge-bot'], ids: [], label: 'merge-ready' })
    assert.deepEqual(parseMergeNotice({ logins: ['a'], ids: [42, 42, 0, -1, 1.5, '7', null, 9007199254740993, 8], label: 'l' }), { logins: ['a'], ids: [42, 8], label: 'l' })
    assert.deepEqual(parseMergeNotice({ logins: ['a'], ids: 'x', label: 'l' })?.ids, [])
    for (const raw of [undefined, null, 'x', {}, { logins: [], label: 'a' }, { logins: ['', ' '], label: 'a' }, { logins: ['a'] }, { logins: ['a'], label: ' ' }, { logins: 'a', label: 'a' }]) assert.equal(parseMergeNotice(raw), undefined, JSON.stringify(raw))
  })

  it('is read into the configuration only when it is valid', () => {
    assert.deepEqual((parseConfig({ ...base, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready' } }) as Config | null)?.mergeNotice, config)
    assert.equal((parseConfig({ ...base, mergeNotice: { logins: [] } }) as Config | null)?.mergeNotice, undefined)
    assert.notEqual(parseConfig({ ...base, mergeNotice: 'oops' }), null, 'a section that cannot be read does not make the configuration unusable')
  })
})
