import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'sr-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const RUN = '\u0073crum'
const expandingIn = (command: string): readonly string[] => {
  const first = simpleCommands(command).find((one) => one.words[0] === 'a')
  return (first?.expanding ?? []).map((index) => first?.words[index] ?? '')
}
/** The words the shell expands in all the commands of the line, not only the one that starts with `a`; the `{` that opens a group is a keyword and is left out. */
const expandingAnywhere = (command: string): readonly string[] => simpleCommands(command).flatMap((one) => (one.expanding ?? []).map((index) => one.words[index] ?? '').filter((word) => word !== '{'))

/** Words in quotes that the shell still splits into several words, or that a parameter's own name decides. */
const QUOTED_MANY: readonly string[] = ['"${@}"', '"${@:1}"', '"${!X}"', '"${=X}"', '"${(s: :)X}"', '"${*}"', 'one"${@}"', '--x="${!X}"']
/** Words in quotes that stay one word, and that a plain name, a count or a default decides. */
const QUOTED_ONE: readonly string[] = ['"${X}"', '"${#X}"', '"${X:-a}"', '"${1}"', '"${_x}"', '"${X}y"', '"$X"', '"a b"']
/** Words that a group of the shell turns into other words: a pattern of zsh, a substitution of a process, the negation and the repeat of an extended pattern. */
const GROUPED: readonly string[] = ['<(x)', '>(x)', 'd(e)cide', '(decide)', 'd(e|x)cide', '^q', 'decide#', 'one~two', 'one#']

describe('the words in quotes that are many words, and the words of a group', () => {
  it('are found as words the shell expands, each of them, wherever they stand', () => {
    for (const word of [...QUOTED_MANY, ...GROUPED]) {
      assert.equal(expandingIn(`a ${word}`).length, 1, word)
      assert.equal(expandingIn(`a b ${word} c`).length, 1, word)
    }
  })

  it('are found when the group is in the word that names the program itself', () => {
    for (const word of ['d(e)cide', 'd(e|x)cide', 'agenc(y)']) assert.equal(expandingAnywhere(`${word} 5`).length, 1, word)
  })

  it('are not found among the words in quotes that stay one word, nor in the lines of a function, an array or a subshell', () => {
    for (const word of QUOTED_ONE) assert.deepEqual(expandingIn(`a ${word} b`), [], word)
    for (const command of ['a b; f() { c; }', 'a b; x=(c d)', 'a b; (cd d; c)', 'a b && (c d)', 'a b | (c)', 'a b; if c; then (d); fi', 'a b; x+=(c)', 'f() { c; }', 'x=(c d)', 'x+=(c d)', 'if c; then (d); fi', 'function f { c; }']) {
      assert.deepEqual(expandingAnywhere(command), [], command)
    }
  })
})

describe('a subcommand of the agency CLI or of the harness that such a word fills in or stands in the place of', () => {
  const PROGRAMS: readonly string[] = ['agency', RUN]
  const WRAPPERS: readonly string[] = ['', 'env A=1 ', 'sudo ', 'time ']
  const AFTER: readonly string[] = ['', ' --help', ' 5']

  it('is refused with the reason that it is decided when the line runs, in front of the subcommand, in its place and glued to it', () => {
    for (const program of PROGRAMS) for (const wrapper of WRAPPERS) for (const word of [...QUOTED_MANY, ...GROUPED]) for (const after of AFTER) {
      for (const command of [`${wrapper}${program} ${word}${after}`, `${wrapper}${program} --org ${word} status${after}`]) {
        assert.match(guarded(command) ?? '', /decided when the line runs|runtime command/, command)
      }
    }
  })

  it('lets through a line with a word in quotes that stays one word, in the same places', () => {
    for (const program of PROGRAMS) for (const word of QUOTED_ONE) {
      assert.equal(guarded(`${program} status ${word}`), null, `${program} ${word}`)
      assert.equal(guarded(`${program} --org acme status ${word}`), null, `${program} ${word}`)
    }
  })

  it('is refused when the file that is written has a group in its name, in the folder of the harness or above a folder of its own', () => {
    const WRITERS: readonly string[] = ['echo x >', 'echo x >>', 'echo x >|', 'echo x | tee', 'cp f', 'ln -f f', 'rm -f', 'mv f']
    const NAMES: readonly string[] = [`${p.dir}/(config).json`,`${p.dir}/(config|x).json`, `${p.dir}/talk/(inbox)/a`]
    for (const writer of WRITERS) for (const name of NAMES) assert.notEqual(guarded(`${writer} ${name}`), null, `${writer} ${name}`)
    for (const writer of WRITERS) assert.notEqual(guarded(`cd ${p.dir} && ${writer} (config).json`), null, `${writer} after a cd`)
  })

  it('lets through a write to a file with a group in its name in a folder that is not the harness', () => {
    for (const writer of ['echo x >', 'echo x | tee', 'cp f', 'rm -f']) assert.equal(guarded(`${writer} /work/app/(out).txt`), null, writer)
  })

  it('lets ordinary lines through that have a group or a name of a file with a glob after another word', () => {
    for (const command of ['cat src/cli.ts test/*.ts', 'git diff -- "test/*.ts"', 'git log --oneline -- "src/*.ts"', 'ls /work/agency/*.md', 'cd /work/agency && (ls; pwd)', 'f() { ls; }; f', 'x=(a b); echo "${x[@]}"', 'diff <(ls a) <(ls b)']) {
      assert.equal(guarded(command), null, command)
    }
  })
})
