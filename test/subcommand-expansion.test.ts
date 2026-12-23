import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-expansion-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const RUN = '\u0073crum'

/** The words that the shell expands into other words when it runs the command: one of each kind, and a plain word in quotes next to each, which it does not. */
const EXPANDING: readonly string[] = ['$X', '$(cat f)', '`cat f`', '"${a[@]}"', '"$@"', '{one,two}', 'o?e', 'o[n]e', 'o*']
const NOT_EXPANDING: readonly string[] = ['"$X"', "'{one,two}'", '"o?e"', '"o*"', '"$(cat f)"', 'plain']

describe('the words of a command that the shell expands into other words', () => {
  const expandingIn = (command: string): readonly string[] => {
    const first = simpleCommands(command).find((one) => one.words[0] === 'a')
    return (first?.expanding ?? []).map((index) => first?.words[index] ?? '')
  }

  it('are found, each kind of them, wherever they stand in the command', () => {
    for (const word of EXPANDING) {
      assert.equal(expandingIn(`a ${word}`).length, 1, word)
      assert.equal(expandingIn(`a b ${word} c`).length, 1, word)
      assert.equal(expandingIn(`a b${word}`).length, 1, `glued to a word: ${word}`)
    }
  })

  it('are not found among the words in quotes, or the plain ones', () => {
    for (const word of NOT_EXPANDING) assert.deepEqual(expandingIn(`a ${word} b`), [], word)
  })
})

describe('a subcommand of the agency CLI or of the harness that the shell expands', () => {
  const PROGRAMS: readonly string[] = ['agency', RUN]
  const WRAPPERS: readonly string[] = ['', 'env A=1 ', 'sudo ', 'time ']
  const AFTER: readonly string[] = ['', ' --help', ' -h', ' 5']

  it('is refused with the reason that it is decided when the line runs, in the place of the subcommand, in front of it and glued to it', () => {
    for (const program of PROGRAMS) for (const wrapper of WRAPPERS) for (const word of EXPANDING) for (const after of AFTER) {
      for (const command of [`${wrapper}${program} ${word}${after}`, `${wrapper}${program} --org ${word} status${after}`, `${wrapper}${program} one${word}${after}`]) {
        assert.match(guarded(command) ?? '', /decided when the line runs|runtime command/, command)
      }
    }
  })

  it('is refused with the signing reason when it is written out and signs, expanded words after it or not', () => {
    for (const word of ['', ...EXPANDING]) {
      for (const command of [`agency decide 5 ${word}`, `agency --org acme decide 5 ${word}`, `agency decide --text ${word}`]) assert.match(guarded(command) ?? '', /signs with a key/, command)
    }
  })

  it('lets the lines through that name a subcommand that is written out and is not a signing one, or ask for the help of a signing one', () => {
    for (const word of ['', ...EXPANDING]) for (const command of [`agency status ${word}`, `agency --org acme status ${word}`]) assert.equal(guarded(command), null, command)
    for (const command of ['agency decide --help', 'agency device-add -h', 'agency --org acme decide --help', 'agency status --help', 'agency --help']) assert.equal(guarded(command), null, command)
  })

  it('lets ordinary commands through that name a repository alike, with a quoted filter or a quoted pattern', () => {
    for (const command of [
      'gh issue view 12 -R acme/agency',
      "gh api repos/acme/agency --jq '{a, b}'",
      'gh issue list -R acme/agency --search "title:*x*"',
      "gh api repos/acme/agency --jq '.[] | select(.a == \"?\")'",
      'gh pr list -R acme/agency --search "is:open label:x"',
      'git -C /work/agency log --oneline',
      'ls /work/agency/*.md',
    ]) {
      assert.equal(guarded(command), null, command)
    }
  })
})
