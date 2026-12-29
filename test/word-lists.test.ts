import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { shownByLine } from '../src/hooks/shown-values.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'wl-')))
const [keys, work] = [join(root, 'agent-keys'), join(root, 'work')]
for (const folder of [keys, work]) mkdirSync(folder)
writeFileSync(join(keys, 'one'), 'made-up')
const isRefused = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true }) !== null

/** The ways to lay out the words of a list, from the parenthesis on. */
const LAYOUTS: Readonly<Record<string, (words: readonly string[]) => string>> = {
  'on one line': (words) => `(${words.join(' ')})`,
  'a word on each line': (words) => `(\n  ${words.join('\n  ')}\n)`,
  'the first word behind the parenthesis': (words) => `(${words.join('\n')})`,
  'comments and blank lines between': (words) => `(\n  # one\n\n  ${words.join(' # two, three\n\n  ')}\n)`,
  'two words on the last line': (words) => `(\n${words.slice(0, -1).join('\n')} ${words.at(-1)}\n)`,
  'the end of a line taken out': (words) => `(${words.join(' \\\n  ')})`,
  'semicolons, as zsh takes them': (words) => `(${words.join('; ')})`,
}

/** Lists that the guard refuses as a command. */
const REFUSED = [['cat', `${keys}/one`], ['cat', 'docs/a', `${keys}/one`], ['scrum', 'runtime', 'x'], ['scrum', '"$x"', 'y'], ['scrum', 'r*'], ['scrum', '(runtime)', 'y'], ['$(echo cat)', 'docs/a', `${keys}/one`], ['cat', 'b=(x)', `${keys}/one`], ['cat', `$(echo ${root})/agent-keys/one`], ['"$a"', '"$b"'], ['"a|$p/x"', '"b|$p/x"'], ['"$p/x"', '"$p/y"']]
/** Lists of the same kinds that it lets through. */
const OPEN = [['cat', 'docs/a'], ['cat', 'docs/a', 'docs/b'], ['scrum', 'board', 'x'], ['ls', '"$x"', 'y'], ['ls', 'r*'], ['ls', '(a|b)', 'y'], ['cat', '$(echo docs/a)', 'docs/b'], ['cat', `$(echo ${root})/docs/one`], ['npm', 'run', "'a | b'"], ['"$a"', 'docs/a'], ['docs/a', '"$p/x"']]

const HEADS = ['a=', 'a+=', 'typeset -a a=', 'local a=', 'export a=', 'a[1,2]=', 'x=1 a=']
const USE = '\n"${a[@]}"'

describe('a list over several lines', () => {
  for (const [layout, laidOut] of Object.entries(LAYOUTS)) {
    it(`gets the answer of a list on one line: ${layout}`, () => {
      for (const words of REFUSED) assert.equal(isRefused(`a=${laidOut(words)}${USE}`), true, `refused: ${laidOut(words)}`)
      for (const words of OPEN) assert.equal(isRefused(`a=${laidOut(words)}${USE}`), false, `open: ${laidOut(words)}`)
    })
  }

  it('is one list whatever stands in front of its parenthesis', () => {
    const laidOut = LAYOUTS['a word on each line'] as (words: readonly string[]) => string
    for (const head of HEADS) {
      assert.equal(isRefused(`${head}${laidOut(['scrum', 'runtime', 'x'])}${USE}`), true, head)
      assert.equal(isRefused(`${head}${laidOut(['scrum', 'board', 'x'])}${USE}`), false, head)
    }
    assert.equal(isRefused('echo "$(a=(\nscrum\nruntime\nx\n); "${a[@]}")"'), true)
  })

  it('is no list of a loop: a loop gives its words one by one, and no command gets them together', () => {
    for (const head of ['for a ', 'for a b ', 'foreach a ', 'select a ']) {
      for (const list of ['(\n"$HOME/a"\n"$HOME/b"\n)', '(\nmv\n"$x"\n"$y"\n)']) assert.equal(isRefused(`${head}${list} cat $a${head === 'foreach a ' ? '; end' : ''}`), false, head)
      assert.equal(isRefused(`${head}(\nagent-keys\nagent-keys\n) cat ${root}/$a/one${head === 'foreach a ' ? '; end' : ''}`), true, head)
    }
  })

  it('gives a variable the words that stand in it', () => {
    for (const list of ['(b\nagent-keys)', '((b)\n(agent-keys))']) assert.equal(isRefused(`a=${list}\ncat ${root}/$a/one`), true, list)
    for (const list of ['(b\nc)', '((b)\n(c))']) assert.equal(isRefused(`a=${list}\ncat ${root}/$a/one`), false, list)
  })

  it('is a stack of folders where it is given to the stack', () => {
    assert.equal(isRefused(`dirstack=(\n/x\n${keys}\n)\ncat ~1/one`), true)
    assert.equal(isRefused(`dirstack=(\n/x\n${work}\n)\ncat ~1/one`), false)
    // A folder with a link to the keys: neither its name nor the file's name tells, and no line of the list alone puts it on the stack.
    const holder = join(root, 'holder')
    mkdirSync(holder)
    symlinkSync(keys, join(holder, 'k'))
    assert.equal(isRefused(`dirstack=(\n/x\n${holder}\n)\ncat ~1/k/one`), true)
    assert.equal(isRefused(`x=(\n/x\n${holder}\n)\ncat ~1/k/one`), false)
  })

  it('ends at its parenthesis: what stands behind it is read as commands', () => {
    for (const behind of [`\ncat ${keys}/one`, `; cat ${keys}/one`, ` cat ${keys}/one`, `\n(\ncat ${keys}/one\n)`]) {
      assert.equal(isRefused(`a=(\nb\nc\n)${behind}`), true, behind)
      assert.equal(isRefused(`a=(\nb\nc\n)${behind.replace(`${keys}/one`, 'docs/a')}`), false, behind)
    }
  })

  it('is no list where the parentheses hold commands: each line is one of its own', () => {
    for (const line of ['(\nscrum\nruntime\n)', 'a=(b\nc)\n(\nscrum\nruntime\n)', 'f() (\nscrum\nruntime\n)', 'for x in a; do (\nscrum\nruntime\n); done', 'a=1 && (\nscrum\nruntime\n)', 'for x; (\nscrum\nruntime\n)'])
      assert.equal(isRefused(line), false, line)
    // What a substitution prints is a value that the line does not show: the folder in front of it decides.
    const printed = (folder: string): string => `(\necho $(echo agent-keys)\ncat ${folder}/$(echo b)/one\n)`
    assert.equal(isRefused(printed(root)), true)
    assert.equal(isRefused(printed(work)), false)
    // A line of such a group gets nothing that a line in front of it prints.
    assert.deepEqual(shownByLine(simpleCommands('(\necho $(echo agent-keys)\nx=$(echo b)\n)')).textsOf('x'), ['b'])
  })

  it('is one command more behind those of its lines, with the places of what the shell fills in', () => {
    const listed = (line: string) => simpleCommands(line).filter(({ fills }) => fills !== undefined).map(({ words, expanding, filled, fills, isPiped }) => ({ words, expanding, filled, fills, isPiped }))
    const none = { expanding: undefined, filled: undefined, isPiped: undefined }
    for (const line of ['a=(b c)', 'a=()', 'a=(\n)', 'a=(\nb c\n)', '(b\nc)', '$(b\nc)', 'x a (b\nc)', 'for x b(c\nd)', 'for x y (b\nc) d', 'a=1 (b\nc)']) assert.deepEqual(listed(line), [], line)
    assert.deepEqual(listed('a=(b\nc)'), [{ ...none, words: ['b', 'c'], fills: 'a' }])
    assert.deepEqual(listed('a=(b\n*.c "$d")'), [{ ...none, words: ['b', '*.c', '$d'], expanding: [1], filled: [2], fills: 'a' }])
    assert.deepEqual(listed('a=(b\n(c) d)'), [{ ...none, words: ['b', '()', 'd'], expanding: [1], fills: 'a' }])
    assert.deepEqual(listed('a=(b\n(c d))'), [{ ...none, words: ['b', '()'], expanding: [1], fills: 'a' }])
    assert.deepEqual(listed('a=(b\nd=(e\nf)\nc)'), [{ ...none, words: ['b', '()', 'd=', 'c'], expanding: [1], fills: 'a' }])
    assert.deepEqual(listed('a=(b\nc)\n(d\ne)'), [{ ...none, words: ['b', 'c'], fills: 'a' }])
    assert.deepEqual(listed('a=(b\nc | )\nd'), [{ ...none, words: ['b', 'c'], fills: 'a', isPiped: true }])
    assert.equal(simpleCommands('a=(b\nc)').at(-1)?.fills, 'a')
  })
})
