import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wordsOf } from '../src/timeline/words.ts'

const ROOT = '/home/alice/work/app'
const words = (raw: unknown, most = 120) => wordsOf(raw, most, ROOT)

test('a short line of the work is carried as it is', () => {
  assert.deepEqual(words('Add the route GET /api/orgs/{org}/timelines'), { text: 'Add the route GET /api/orgs/{org}/timelines', isWithheld: false })
  assert.deepEqual(words('Fix the `fold` test in src/timeline/fold.ts'), { text: 'Fix the `fold` test in src/timeline/fold.ts', isWithheld: false })
})

test('a text that is not there is nothing, and nothing was left out', () => {
  for (const raw of [undefined, null, 7, '', '  \n\t', ' '.repeat(5000)]) assert.deepEqual(words(raw), { isWithheld: false })
})

test('a secret anywhere in the text leaves the whole text out, though only its first line would be carried', () => {
  const token = `ghp_${'a1B2'.repeat(9)}`
  assert.deepEqual(words(`Rotate ${token}`), { isWithheld: true })
  assert.deepEqual(words(`Rotate the token\n${token}`), { isWithheld: true })
  assert.deepEqual(words(`${'Rotate the token now. '.repeat(8)}${token}`), { isWithheld: true })
})

test('a command line is left out', () => {
  for (const raw of ['cd app && npm test', 'echo $(date)', 'cat log | head', 'make || true', 'build 2>&1', '$ npm test', 'Run this:\n$ make']) {
    assert.deepEqual(words(raw), { isWithheld: true }, raw)
  }
})

test('a path of the machine outside the project is left out, and one inside is written from the project', () => {
  for (const raw of ['Read /etc/hosts', 'Copy ~/notes.txt', 'Look at ../other/file', 'Open (/Users/bob/x)', 'Log in /var/tmp/run', 'See file:///srv/a', 'Edit C:\\temp\\a', `Read ${ROOT}-private/key`, `Read ${ROOT}/../other`]) {
    assert.deepEqual(words(raw), { isWithheld: true }, raw)
  }
  assert.deepEqual(words(`Read ${ROOT}/src/main.ts`), { text: 'Read src/main.ts', isWithheld: false })
})

test('a session in a home folder has no project whose paths could be shown', () => {
  assert.deepEqual(wordsOf('Read /home/alice/notes', 120, '/home/alice'), { isWithheld: true })
  assert.deepEqual(wordsOf('Read /home/alice/notes', 120, null), { isWithheld: true })
})

test('a path of the machine is found whatever stands in front of it', () => {
  const carried = (text: string): boolean => wordsOf(text, 200, ROOT).text !== undefined
  // The brackets and letters of Japanese text stand in front of the first four.
  const out = [
    'Read \u300c/Users/bob/x\u300d', '\uff08/etc/hosts\uff09', '\u30d5\u30a1/Users/bob/x', '\u300c../other\u300d', '**/Users/bob/x**', '->/var/log/x', '\u201c~/notes\u201d', 'see $HOME/notes',
    'see ${HOME}/notes', 'see "$HOME"/notes', '_/Users/bob/x_', 'Read /run/secrets/x', 'Format /dev/disk1', 'Read /System/Library/x', 'Read /proc/1/environ', 'Read /users/bob/x', 'PATH:/home/bob', 'Open C:/Users/bob',
  ]
  for (const text of out) assert.equal(carried(text), false, text)
  const kept = ['Fix src/etc/x', 'See https://var.example/home', 'See x.example/home', 'Add GET /users/{id}/posts', 'Add GET /users/:id/posts', 'Add the /users route', 'Add GET /users/me/posts', 'Add /run command', 'Wait.../then']
  for (const text of kept) assert.equal(carried(text), true, text)
})

test('only a whole folder of the project is taken off the front of a path', () => {
  assert.deepEqual(wordsOf(`Read ${ROOT}/src/main.ts`, 120, `${ROOT}/`), { text: 'Read src/main.ts', isWithheld: false })
  assert.deepEqual(wordsOf('Read work/app/src/main.ts', 120, 'alice/work/app'), { text: 'Read work/app/src/main.ts', isWithheld: false })
  assert.deepEqual(wordsOf('Read a/b/c/d/x', 120, 'a/b/c/d'), { text: 'Read a/b/c/d/x', isWithheld: false })
  assert.deepEqual(wordsOf('Read alice/work/app/x', 120, 'alice/work/app'), { text: 'Read alice/work/app/x', isWithheld: false })
})

test('the first line that says something is carried, without hidden characters, cut to the length', () => {
  assert.deepEqual(words('\n\n Write\tthe\u200b test \u202e now\nsecond line'), { text: 'Write the test  now', isWithheld: false })
  assert.deepEqual(words('abcdef ghij', 7), { text: 'abcdef', isWithheld: false })
  assert.deepEqual(words('\u{1f600}\u{1f600}\u{1f600}', 2), { text: '\u{1f600}\u{1f600}', isWithheld: false })
  assert.deepEqual(words('\u200b\u200b'), { isWithheld: false })
})

test('a text too long to be read through is left out', () => {
  assert.deepEqual(words('word '.repeat(801)), { isWithheld: true })
})
