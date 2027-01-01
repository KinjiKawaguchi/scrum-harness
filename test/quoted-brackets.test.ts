import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-quoted-brackets-')))
const START = join(ROOT, 'dev', 'work')
const KEYS = join(ROOT, 'dev', 'made-up-keys')
for (const dir of [START, KEYS]) mkdirSync(dir, { recursive: true })

const reasonOf = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: START, tool_input: { command } }, paths(join(ROOT, 'state')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

const isExpanding = (word: string): boolean => simpleCommands(`cat ${word}`)[0]?.expanding?.includes(1) === true

describe('a bracket in quotes', () => {
  it('is text where no `$` stands in front of it in the word', () => {
    for (const word of ['"a[@b]"', '"a[*]"', '"x|[@./]/?y/(one|two)"', '"[@]"\'$\'']) assert.equal(isExpanding(word), false, word)
  })

  it('passes a search for such a text', () => {
    for (const line of ['git grep -nE "lib/parts|[@./]/?parts/(one|two)" -- src', 'grep -rE "[@./]/?parts/(one|two)" src | cut -c1-80', 'grep -n "a[*]/?b/(c|d)" notes.txt']) assert.equal(reasonOf(line), null, line)
  })

  it('stays all the words of an array behind a `$`', () => {
    const words = ['"${a[@]}"', '"${a[*]}"', '"${!a[@]}"', '"${a[@]:1}"', '"$a[@]"', '"$a[*]"', '"x$a[@]y"', '"$=a[@]"', '"$a[1,2][@]"', '"${b}-$a[@]"', '$a"[@]"', '"$a[\\\n@]"']
    for (const word of words) assert.equal(isExpanding(word), true, word)
  })

  it('refuses a way up behind a pattern, in or behind the words of an array', () => {
    for (const line of ['cat "f*/$a[@]/../x"', 'cat "f*/${a[@]}/../x"', 'cat f*/../x', 'cat [@./]/../x']) assert.notEqual(reasonOf(line), null, line)
  })
})
