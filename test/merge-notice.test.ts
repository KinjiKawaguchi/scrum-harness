import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, type Config } from '../src/config.ts'
import { config as base } from './helpers.ts'
import { parseMergeNotice } from '../src/notices/config.ts'
import { noticeLine, ownerOf, parseGaveUp, pendingNotices, REASON_LIMIT, type CommentView, type OpenPullView } from '../src/notices/gave-up.ts'

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const config = { logins: ['merge-bot'], label: 'merge-ready' }
const members = ['alice', 'bob']
const pull = (over: Partial<OpenPullView> = {}): OpenPullView => ({ repo: 'acme/app', number: 7, body: 'Owner of this change: alice\n\nWhy', labels: ['area:web'], headSha: SHA, ...over })
const comment = (over: Partial<CommentView> = {}): CommentView => ({ id: 1, repo: 'acme/app', number: 7, author: 'merge-bot', body: `Merge train: gave up at ${SHA.slice(0, 8)}: checks failed`, createdAt: '2026-12-07T01:00:00Z', ...over })

describe('the first line of a gave-up comment', () => {
  it('reads the commit and the reason of exactly that line, and nothing from the lines after it', () => {
    assert.deepEqual(parseGaveUp(`Merge train: gave up at ${SHA}: the check "build" failed\nmore text`), { sha: SHA, reason: 'the check "build" failed' })
    assert.deepEqual(parseGaveUp('Merge train: gave up at abcdef01: x\r\nmore'), { sha: 'abcdef01', reason: 'x' })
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

  it('cleans the reason: no control or invisible characters, trimmed, at most 200 characters counted as characters, and never empty', () => {
    assert.equal(parseGaveUp('Merge train: gave up at abcdef01: a\u0007b​c‮d  ')?.reason, 'abcd')
    assert.equal(parseGaveUp(`Merge train: gave up at abcdef01: ${'x'.repeat(500)}`)?.reason.length, REASON_LIMIT)
    assert.equal([...(parseGaveUp(`Merge train: gave up at abcdef01: ${'\u{1F600}'.repeat(300)}`)?.reason ?? '')].length, REASON_LIMIT)
    assert.equal(parseGaveUp('Merge train: gave up at abcdef01: ​\u0007 '), null)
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

  it('takes a login without case and without the [bot] suffix, and leaves another login alone', () => {
    for (const author of ['Merge-Bot', 'merge-bot[bot]']) assert.equal(pendingNotices([pull()], [comment({ author })], config, members).length, 1, author)
    assert.equal(pendingNotices([pull()], [comment({ author: 'merge-bot-2' })], config, members).length, 0)
  })

  it('keeps the newest comment for a pull request and commit, and tells two commits and two repositories apart', () => {
    const older = comment({ id: 1, createdAt: '2026-12-07T01:00:00Z', body: `Merge train: gave up at ${SHA.slice(0, 8)}: old` })
    const newer = comment({ id: 2, createdAt: '2026-12-07T02:00:00Z', body: `Merge train: gave up at ${SHA.slice(0, 8)}: new` })
    assert.deepEqual(pendingNotices([pull()], [newer, older], config, members).map((notice) => notice.reason), ['new'])
    const other = pull({ repo: 'acme/web', body: 'Owner of this change: bob' })
    const made = pendingNotices([pull(), other], [comment(), comment({ id: 3, repo: 'acme/web' })], config, members)
    assert.deepEqual(made.map((notice) => `${notice.repo}:${notice.member}`).sort(), ['acme/app:alice', 'acme/web:bob'])
  })

  it('says nothing for a comment on another pull request, one that names a commit the head does not start with, or a reason that is empty', () => {
    assert.equal(pendingNotices([pull()], [comment({ number: 8 })], config, members).length, 0)
    assert.equal(pendingNotices([pull()], [comment({ body: 'Merge train: gave up at 12345678: x' })], config, members).length, 0)
    assert.equal(pendingNotices([pull()], [comment({ body: 'Merge train: gave up at abcdef01: ​' })], config, members).length, 0)
  })
})

describe('the mergeNotice section of the configuration', () => {
  it('needs a login and a label, trims, drops blank and repeated logins, and is left out when it cannot be read', () => {
    assert.deepEqual(parseMergeNotice({ logins: [' merge-bot ', '', 'merge-bot', 3], label: ' merge-ready ' }), { logins: ['merge-bot'], label: 'merge-ready' })
    for (const raw of [undefined, null, 'x', {}, { logins: [], label: 'a' }, { logins: ['', ' '], label: 'a' }, { logins: ['a'] }, { logins: ['a'], label: ' ' }, { logins: 'a', label: 'a' }]) assert.equal(parseMergeNotice(raw), undefined, JSON.stringify(raw))
  })

  it('is read into the configuration only when it is valid', () => {
    assert.deepEqual((parseConfig({ ...base, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready' } }) as Config | null)?.mergeNotice, config)
    assert.equal((parseConfig({ ...base, mergeNotice: { logins: [] } }) as Config | null)?.mergeNotice, undefined)
    assert.notEqual(parseConfig({ ...base, mergeNotice: 'oops' }), null, 'a section that cannot be read does not make the configuration unusable')
  })
})
