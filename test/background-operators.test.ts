import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { inEitherReading } from '../src/hooks/shell-escapes.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

/** A call that the guard refuses wherever it is run, and one that it lets through. */
const CALL = 'scrum runtime x'
const HARMLESS = 'echo a'

/** Each operator of bash and zsh that ends a command, with a command (`NEXT`) joined to it. */
const OPERATORS: readonly string[] = [
  ': ;NEXT',
  ': &NEXT',
  ': &&NEXT',
  'false ||NEXT',
  ': |NEXT',
  ': |&NEXT',
  ': &!NEXT',
  ': &|NEXT',
  ': &!\\\nNEXT',
  ': \\;&!NEXT',
  ': a\\&&!NEXT',
  ': \\|&!NEXT',
  ': 2>&1&!NEXT',
  '( : &!NEXT )',
  ': &!! NEXT',
  'case x in x) : ;|x) NEXT ;; esac',
  'case x in x) : ;&y) NEXT ;; esac',
  'case x in x) : ;;x) NEXT ;; esac',
]

/** A `!` behind these is a part of the name of the next program to both shells, which is another program than the one behind it. */
const NAMES: readonly string[] = [': &&!NEXT', ': |&!NEXT', ': ;!NEXT', ': &!!NEXT', '(!NEXT)', ': &\\\n!NEXT']

const lineOf = (form: string, next: string): string => form.replace('NEXT', () => next)

/** Each way a line is read, as the words of its commands. */
function readingsOfLine(line: string): readonly string[] {
  const seen: string[] = []
  inEitherReading(() => seen.push(JSON.stringify(simpleCommands(line).map((command) => command.words))), () => false)
  return [...new Set(seen)]
}

describe('a command that is joined to an operator', () => {
  it('gets the answer that it gets with a blank in front of it', () => {
    for (const form of OPERATORS) {
      assert.ok(isRefused(lineOf(form, CALL)), lineOf(form, CALL))
      assert.equal(isRefused(lineOf(form, HARMLESS)), false, lineOf(form, HARMLESS))
    }
  })

  it('is another program where both shells take the `!` for a part of its name', () => {
    for (const form of NAMES) assert.equal(isRefused(lineOf(form, CALL)), false, lineOf(form, CALL))
  })

  it('is read a second time only behind `&!`', () => {
    for (const line of [': & a', ': &a', ': &&!a', ': |&!a', ': ;!a', ': ;&!a', ': & !a', ': &\\\n!a', '(!a)', 'a 2>&1', 'a &>b', 'a >&!b']) assert.equal(readingsOfLine(line).length, 1, line)
    assert.deepEqual(readingsOfLine(': &!a'), [JSON.stringify([[':'], ['!a']]), JSON.stringify([[':'], ['a']])])
  })

  it('is read at each depth by itself', () => {
    const seen = new Set<string>()
    const read = (depth: number): string => simpleCommands(': &!a', depth).at(-1)?.words[0] ?? ''
    inEitherReading(() => seen.add(`${read(0)} ${read(1)}`), () => false)
    assert.deepEqual([...seen].sort(), ['!a !a', '!a a', 'a !a', 'a a'])
  })

  it('is read beside each reading of a brace, and not only together with it', () => {
    const both = [[['echo', 'a}'], ['!b']], [['echo', 'a'], ['}'], ['!b']], [['echo', 'a}'], ['b']], [['echo', 'a'], ['}'], ['b']]]
    assert.deepEqual([...readingsOfLine('echo a} &!b')].sort(), both.map((words) => JSON.stringify(words)).sort())
  })
})
