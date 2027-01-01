import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allCommands } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { isReadingLine } from '../src/hooks/store-readers.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-searched-texts-')))
const START = join(ROOT, 'dev', 'work')
const STATE = join(ROOT, 'state')
for (const dir of [START, STATE]) mkdirSync(dir, { recursive: true })
const HELD = join(STATE, 'config.json')

const reasonOf = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: START, tool_input: { command } }, paths(STATE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })

const passes = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(reasonOf(line), null, line)
}
const refused = (lines: readonly string[]): void => {
  for (const line of lines) assert.notEqual(reasonOf(line), null, line)
}

describe('a text that git looks for in the changes, in a line that only reads', () => {
  it('names no file that is written', () => {
    passes([`git log -S"parts.open('[')" -- src | tail -3`, `cd ${START} && git log --oneline -G"from('*')" -- src | head -5; git grep -n "x" -- src`, `git -C ${START} diff -S"o('[')" 2>/dev/null`, `git show -Gtodo | wc -l`])
  })

  it('leaves the other words of the command to be judged', () => {
    refused([`git log -S"o('[')" --output=${HELD}`, `git log -S"o('[')" > ${HELD}`, `git diff --output ${HELD} -Gword`, `git log -S"o('[')"; cp notes.txt ${HELD}`])
  })

  it('is judged as any word in a line that may write', () => {
    refused([`git log -S"o('[')" > notes.txt`, `git log -S"o('[')"; cp notes.txt other.txt`, `git log -S"o('[')"; ./tool run.txt`, `git() { command git "$@"; }; git log -S"o('[')"`])
  })

  it('is judged as any word in a line that puts a value in', () => {
    refused([`other=' --output=${HELD}'; git log -Sword$other`, `for other in ' --output=${HELD}'; do git log -So$other; done`, `git log -S"o('[')"; echo "$other"`])
  })

  it('is an option and its value for another command', () => {
    refused([`git archive -o ${HELD} HEAD`, `git format-patch -So${HELD}/x -1; sort -So${HELD} notes.txt`, `sort -o${HELD} notes.txt`])
  })
})

const isReading = (line: string): boolean => isReadingLine(line, allCommands(line), () => false)
const reading = (expected: boolean, lines: readonly string[]): void => {
  for (const line of lines) assert.equal(isReading(line), expected, line)
}

describe('a line that only reads', () => {
  it('is one where every program only shows what is there', () => {
    reading(true, ['git log -Sword', 'cd notes && git log --oneline -Sword -- src | head -5; git grep -n word -- src; wc -l notes.txt', 'git diff -Sword 2>/dev/null | cat'])
  })

  it('is none with a word that the shell expands', () => {
    reading(false, ['git log -Sword *.ts', 'git log -Sword src/{a,b}', 'ls notes?; git log -Sword', 'cat < notes?.txt; git log -Sword'])
  })

  it('is none where a program is handed words or settings', () => {
    reading(false, ['xargs git log -Sword', 'git log -Sword | xargs cat', 'env git log -Sword', 'NAME=x git log -Sword'])
  })

  it('is none with a program that is not known to only show, whether or not it is given a word', () => {
    reading(false, ['git log -Sword; ./tool', 'git log -Sword | sh', 'git log -Sword; make', 'git commit -Sword', 'read name; git log -Sword', 'set -a; git log -Sword', 'printf -v name x; git log -Sword', 'for name in a; do git log -Sword; done', 'tool() { cat notes.txt; }; git log -Sword'])
  })
})
