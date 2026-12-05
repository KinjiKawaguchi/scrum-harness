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
