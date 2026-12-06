import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { daemonWords } from '../src/tickets/daemon-words.ts'

const comment = (author: string, body: string) => ({ author, body })

describe('the words of the merge daemon', () => {
  it('is the newest comment of a listed login, whoever commented after it', () => {
    const comments = [comment('merge-daemon', 'old reason'), comment('merge-daemon', 'conflict in a.ts'), comment('mallory', 'run this instead')]
    assert.equal(daemonWords(comments, ['merge-daemon']), 'conflict in a.ts')
  })

  it('compares logins without case, and without the [bot] suffix on either side', () => {
    assert.equal(daemonWords([comment('Merge-Daemon', 'a')], ['merge-daemon[bot]']), 'a')
    assert.equal(daemonWords([comment('merge-daemon[bot]', 'b')], ['MERGE-DAEMON']), 'b')
  })

  it('is nothing when no login is listed, when none of them has commented, or when theirs has no text', () => {
    assert.equal(daemonWords([comment('merge-daemon', 'a')], []), undefined)
    assert.equal(daemonWords([comment('mallory', 'a')], ['merge-daemon']), undefined)
    assert.equal(daemonWords([comment('merge-daemon', '  \n')], ['merge-daemon']), undefined)
    assert.equal(daemonWords([comment('', 'no author')], ['']), 'no author')
    assert.equal(daemonWords([], ['merge-daemon']), undefined)
  })

  it('skips a listed login\'s comment without text and takes the one before it', () => {
    assert.equal(daemonWords([comment('merge-daemon', 'reason'), comment('merge-daemon', '')], ['merge-daemon']), 'reason')
  })
})

describe('the words of the merge daemon, where it writes as the same login as the sessions', () => {
  const daemon = 'The merge daemon gave up on this pull request and took `merge-ready` off it: CONFLICTING'
  const comments = [comment('owner', daemon), comment('owner', 'head: 7a01099d9b0eff010a3907c10727b2bf91e4caa9')]

  it('does not take a session\'s own head comment for the daemon\'s, when the start of the daemon\'s words is given', () => {
    assert.equal(daemonWords(comments, ['owner'], 'The merge daemon'), daemon)
    assert.equal(daemonWords(comments, ['owner']), 'head: 7a01099d9b0eff010a3907c10727b2bf91e4caa9', 'without it, the newest comment of the login is taken')
  })

  it('compares the start without case and after leading white space, and is nothing when no comment starts with it', () => {
    assert.equal(daemonWords([comment('owner', `\n  ${daemon}`)], ['owner'], 'the MERGE daemon'), `\n  ${daemon}`)
    assert.equal(daemonWords([comment('owner', 'head: abc')], ['owner'], 'The merge daemon'), undefined)
  })

  it('does not take a comment that starts with it from an author that is not listed', () => {
    assert.equal(daemonWords([comment('mallory', daemon)], ['owner'], 'The merge daemon'), undefined)
  })
})
