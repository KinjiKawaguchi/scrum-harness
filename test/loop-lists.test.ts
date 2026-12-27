import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { shownByLine } from '../src/hooks/shown-values.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'll-')))
const keys = join(root, 'agent-keys')
const work = join(root, 'work')
for (const folder of [keys, work]) mkdirSync(folder)
writeFileSync(join(keys, 'one'), 'made-up')
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true })

/** Loops that read a key through a variable: no word of the line but the value of the variable says which file. */
const READS = [
  `for x (${keys}/one) cat $x`,
  `for x ( ${keys}/one\n) cat \${x}`,
  `for x (${keys}/one)\ncat $x`,
  `for x (${keys}/one); do cat $x; done`,
  `for x (${keys}/one) { cat $x }\n:`,
  `foreach x (${keys}/one) cat $x; end`,
  `select x (${keys}/one) cat $x`,
  `for a b (${keys}/one z) cat $a`,
  `for x (a) for y (${keys}/one) cat $y`,
  `for x (${keys}/one) for y (a) cat $x`,
  `if true; then for x (${keys}/one) cat $x; fi`,
  `f() { for x (${keys}/one) cat $x }; f`,
  `for d (agent-keys) cat ${root}/$d/one`,
  `for k d in x agent-keys; do cat ${root}/$d/one; done`,
  `for k d in agent-keys x; do cat ${root}/$k/one; done`,
  `for k d (x agent-keys) cat ${root}/$d/one`,
  `foreach k d (x agent-keys) cat ${root}/$d/one; end`,
  `for in in in agent-keys; do cat ${root}/$in/one; done`,
  // A list given to a variable stands in the same way as the list of a loop.
  `f=(${keys}/one); cat $f`,
  // A list over several lines, with a comment, and `in` on a line of its own.
  `for x (a\n# a comment\n${keys}/one) cat $x`,
  `f=(\n  a\n  ${keys}/one\n); cat \${f[@]}`,
  `for x\nin agent-keys; do cat ${root}/$x/one; done`,
  `for k v\nin a agent-keys; do cat ${root}/$v/one; done`,
  // A group inside a list is a part of the pattern that stands there.
  `f=((agent-keys)/a); cat ${root}/$f/one`,
  `cd ${root}; f=((agent-keys)/a z); cat $f/one`,
  `for x ((agent-keys)/a) cat ${root}/$x/one`,
  // A word that may become several cannot be given out by its place, nor can the words of a list with a group in it.
  `for k d ({b,c} agent-keys) cat ${root}/$k/one`,
  `for x y ((a)/b agent-keys c) cat ${root}/$y/one`,
  // What a substitution runs in a list is not a word of the list.
  `for k d ($(pwd) agent-keys) cat ${root}/$d/one`,
  // What a substitution prints is cut into words by the shell, so the words behind it do not stand in the places the line shows.
  ...['$(echo b c)', '$(echo "b c")', '`echo b c`'].flatMap((printed) => [
    `for k d in a ${printed} agent-keys; do cat ${root}/$d/one; done`,
    `for k d\nin a ${printed} agent-keys; do cat ${root}/$d/one; done`,
    `for k d (a ${printed} agent-keys) cat ${root}/$d/one`,
  ]),
]

/** Where the words of a loop end in front of the parentheses, they are its body and not its list: each line that reads nothing guarded, beside one that does. */
const BODIES: readonly (readonly [string, string])[] = [
  ['for x; (ls)', `for x; (cat ${keys}/one)`],
  ['for x\n(echo a)', `for x\n(cat ${keys}/one)`],
  ['for x; (cd src && ls)', `for x; (cd ${keys}; cat one)`],
]

const ORDINARY = [
  'for x (a.txt b.txt) cat $x',
  'for x (*.log) print -r -- $x',
  'for k v (a 1 b 2) print -r -- "$k=$v"',
  'for d (src test) ls $d',
  'for k v in a 1; do print -r -- $k$v; done',
  'foreach x (a b) cat notes/$x; end',
  // Each variable takes its own words in turn, so the one that is printed has no key and two printed together stay few.
  `for k v (${keys}/one a) print -r -- $v`,
  `for k v (${Array.from({ length: 30 }, (_, at) => `k${at} v${at}`).join(' ')}) print -r -- "$k=$v"`,
  // A substitution in front of the loop is not one in its list, and what one runs is not a word of a list.
  `cd $(pwd); for k d in agent-keys b; do cat ${root}/$d/one; done`,
]

/** A line with a value that it does not show is answered by the folder in front of the value: refused above a kept folder, and let through where nothing kept is below. */
const UNSHOWN: readonly ((folder: string) => string)[] = [
  (folder) => `for x; (echo agent-keys); cat ${folder}/$x/one`,
  (folder) => `for x; (echo agent-keys)\ncat ${folder}/$x/one`,
  (folder) => `f=($(: agent-keys) b); cat ${folder}/$f/one`,
]

/** One loop of two variables, with its words behind `in`, on the next line and in parentheses. */
const ofTwo = (words: string, body: string): readonly string[] => [`for k d in ${words}; do ${body}; done`, `for k d\nin ${words}; do ${body}; done`, `for k d (${words}) { ${body}; }`]

describe('the values that a loop gives its variables', () => {
  it('are followed, however the list is written and however many variables take from it', () => {
    for (const line of READS) assert.notEqual(judged(line), null, line)
  })

  it('leave an ordinary loop as it was', () => {
    for (const line of ORDINARY) assert.equal(judged(line), null, line)
  })

  it('leave a value that the line does not show to the folder in front of it', () => {
    for (const line of UNSHOWN) {
      assert.notEqual(judged(line(root)), null, line(root))
      assert.equal(judged(line(work)), null, line(work))
    }
  })

  // Such a line is refused above a kept folder whatever the variable gets, so these ask for its values too.
  it('take no word of the body of a loop, or of what a substitution in a list runs', () => {
    const values = (name: string, line: string): readonly string[] => shownByLine(simpleCommands(line)).textsOf(name)
    for (const [name, line] of [['x', 'for x; (echo agent-keys); cat $x'], ['x', 'for x; (echo agent-keys)\ncat $x'], ['f', 'f=($(: agent-keys) b)']] as const) assert.equal(values(name, line).includes('agent-keys'), false, line)
    for (const [name, line] of [['x', 'for x (agent-keys) cat $x'], ['f', 'f=(agent-keys b)']] as const) assert.equal(values(name, line).includes('agent-keys'), true, line)
  })

  it('are not looked for in the body of a loop, which is judged as commands', () => {
    for (const [harmless, reads] of BODIES) {
      assert.equal(judged(harmless), null, harmless)
      assert.notEqual(judged(reads), null, reads)
    }
  })

  it('are refused where a word is not shown or missing, a later round names what is kept, or the body sets the variable', () => {
    const read = `cat ${root}/$d/one`
    const refused: readonly (readonly [string, string])[] = [['x a y "$Y"', read], ['x a "$Y" b', read], ['x a $(date) b', read], ['x', read], ['x a y b z agent-keys', read], ['x a agent-keys b', `cat ${root}/$k/one`], ['x a y b', `d=agent-keys; ${read}`], ['x a y b', `d="$Y"; ${read}`], ['x a y b', `d+=$Y; ${read}`]]
    for (const [words, body] of refused) for (const line of ofTwo(words, body)) assert.notEqual(judged(line), null, line)
    for (const words of ['x a y b', 'x a y']) for (const line of ofTwo(words, read)) assert.equal(judged(line), null, line)
  })
})
