import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { patternReaches } from '../src/hooks/pattern-reach.ts'
import { matchedBy } from '../src/hooks/renamed-programs.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

// A letter outside the first Unicode plane is one character to the shells and two units of a JavaScript text. The folders are not on the disk.
const GRIN = '\u{1F600}'
const KANJI = '\u{20BB7}'
const state = join(sep, 'zz-astral', GRIN, 'scrum')
const p = paths(state)
const scope = { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [], launchers: [] }, project: { root: '/zz-astral/Work', files: [] }, refusesUnknownTargets: true }
const refuses = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, scope) !== null
const target = configPath(state)

describe('a pattern against a letter outside the first Unicode plane', () => {
  it('is matched by `?` as one character', () => {
    assert.equal(patternReaches(`/zz-astral/?/scrum/config.json`, [target], []), true)
    assert.equal(patternReaches(`/zz-astral/?/scrum`, [target], []), true)
    assert.equal(patternReaches(`/zz-astral/${GRIN}/scrum/conf*`, [target], []), true)
    assert.equal(patternReaches(`/zz-astral/?/${GRIN}/config.json`, [join(sep, 'zz-astral', GRIN, GRIN, 'config.json')], []), true)
    assert.equal(patternReaches(`/zz-astral/${KANJI}/?crum/config.json`, [join(sep, 'zz-astral', KANJI, 'scrum', 'config.json')], []), true)
  })

  it('is matched by a class that names it or does not, as one character', () => {
    assert.equal(patternReaches(`/zz-astral/[${GRIN}]/scrum/config.json`, [target], []), true)
    assert.equal(patternReaches(`/zz-astral/[a${GRIN}b]/scrum/config.json`, [target], []), true)
    assert.equal(patternReaches(`/zz-astral/[!a]/scrum/config.json`, [target], []), true)
    assert.equal(patternReaches(`/zz-astral/[a-z${GRIN}]/scrum/config.json`, [target], []), true)
  })

  it('is matched by the bytes of the letter where the shell counts bytes', () => {
    assert.equal(patternReaches('/zz-astral/????/scrum/config.json', [target], []), true)
  })

  it('is matched by the bytes of a name that the disk holds in another form than the guarded path', () => {
    const composed = `/zz-astral/${GRIN}\u00E9/scrum/config.json`
    assert.equal(patternReaches('/zz-astral/???????/scrum/config.json', [composed], []), true)
    assert.equal(patternReaches('/zz-astral/??????/scrum/config.json', [composed.normalize('NFD')], []), true)
    // One letter in each form: in neither of the two is it all of one.
    assert.equal(patternReaches('/zz-astral/?????/scrum/config.json', [`/zz-astral/\u00E9e\u0301/scrum/config.json`], []), true)
    assert.equal(patternReaches('/zz-astral/????/scrum/other/one', ['/zz-plain/config.json'], [`/zz-astral/${GRIN}/scrum`]), true)
  })

  it('is matched in the name of a link, which may stand for a program', () => {
    const folder = mkdtempSync(join(tmpdir(), 'pattern-astral-'))
    writeFileSync(join(folder, 'plain'), '')
    symlinkSync(join(folder, 'plain'), join(folder, `${GRIN}x`))
    for (const word of [`./${GRIN}?`, `./${GRIN}*`, './?x', `./[${GRIN}]x`]) assert.deepEqual(matchedBy(word, folder).map((path) => path.endsWith(`/${GRIN}x`)), [true], word)
    for (const word of ['./??x', `./${KANJI}?`]) assert.deepEqual(matchedBy(word, folder), [], word)
  })

  it('does not reach where the characters are other than the letter', () => {
    assert.equal(patternReaches('/zz-astral/??/scrum/config.json', [target], []), false)
    assert.equal(patternReaches('/zz-astral/???/scrum/config.json', [target], []), false)
    assert.equal(patternReaches(`/zz-astral/[a]/scrum/config.json`, [target], []), false)
    assert.equal(patternReaches(`/zz-astral/[${KANJI}]/scrum/config.json`, [target], []), false)
    assert.equal(patternReaches('/zz-astral/[\u{1F601}]/scrum/config.json', [target], []), false)
    assert.equal(patternReaches(`/zz-astral/${KANJI}/scrum/config.json`, [target], []), false)
  })

  it('is refused as a place to write to, and the name written out is refused as before', () => {
    for (const written of ['/zz-astral/?/scrum/config.json', `/zz-astral/[${GRIN}]/scrum/config.json`, '/zz-astral/[!a]/scrum/config.json', `/zz-astral/${GRIN}/scrum/config.json`]) {
      assert.equal(refuses(`echo x > ${written}`), true, written)
    }
  })

  it('lets through a line that names other places', () => {
    for (const written of [`/zz-astral/${GRIN}/other.txt`, '/zz-astral/??/other.txt', `/zz-astral/${KANJI}/scrum/config.json`, '/zz-astral/??/scrum/config.json']) {
      assert.equal(refuses(`echo x > ${written}`), false, written)
    }
  })
})
