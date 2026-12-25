import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { effective, isUnreadable } from '../src/hooks/command-reach.ts'
import { aliasesOf, behindAlias, NO_ALIASES } from '../src/hooks/line-aliases.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null
/** What the last command of a line runs by the aliases that the line gives, each command as its words with a blank between them. */
const behind = (line: string): readonly string[] => {
  const commands = simpleCommands(line)
  return behindAlias(commands.at(-1) as (typeof commands)[number], aliasesOf(commands, NO_ALIASES, effective)).map(({ words }) => words.join(' '))
}

describe('what a command runs by an alias', () => {
  it('is the text of the alias with the words of the command', () => {
    for (const [line, expected] of [
      ["alias z='a b'\nz c", ['a b c']], ["alias z='a; b'\nz c", ['a', 'b c']], ['alias z=a y=z\ny c', ['z c', 'a c']], ['alias z=a\nalias z=b\nz', ['a', 'b']], ['alias z=z\nz a', ['z a']], ['alias z=a\nb z', []], ["alias z='a; '\nz b c", ['a', 'b c']], ["alias z='a;'\nz b", ['a', 'b']], ["alias z='a | '\nz b c", ['a', 'b c']], ["alias z='a > '\nz b c", ['a c']], ["alias z='a < '\nz b c", ['a c']], ["alias z='a # b'\nz c", ['a c']], ["alias z='a; '\nz 'b c' d", ['a', 'b c d']], ['alias -- z=a\nz', ['a']], ['alias z\nz', []],
      ["alias z='a ' y=b\nz y c", ['a y c', 'a b c']], ["alias z='a ' y='b ' x=c\nz y x d", ['a y x d', 'a b x d', 'a b c d']], ['alias z=a y=b\nz y', ['a y']], ["alias z='a '\nz", ['a']],
      ["alias -g Q='| a'\nb c Q d", ['b c', 'a d']], ['alias -g Q=a\nQ', ['a']], ['alias -g Q=a P=b\nc Q P', ['c a b']], ['alias -g Q=a\nalias -g Q=b\nc Q', ['c a', 'c b']], ["alias -g Q=a\nb 'c d' Q", ['b c d a']], ["alias -g Q=a\nb 'c;d' Q", ['b c;d a']],
      ['alias -s txt=a\nb.txt c', ['a b.txt c']], ['alias -s txt=a\n./b/c.txt', ['a ./b/c.txt']], ['alias -s txt=a\nb c.txt', []], ['alias -s txt=a\n.txt', []],
      ['aliases[z]=a\nz b', ['a b']], ['galiases[Q]=a\nb Q', ['b a']], ['saliases[txt]=a\nb.txt', ['a b.txt']], ['BASH_ALIASES[z]=a\nz', ['a']],
    ] as const) assert.deepEqual(behind(line), expected, line)
  })
  it('keeps the input and the redirections of the command', () => {
    const [found] = behindAlias({ words: ['z'], redirects: ['a'], inputs: ['b'] }, aliasesOf([{ words: ['alias', 'z=c'], redirects: [] }], NO_ALIASES, effective))
    assert.deepEqual([found?.words, found?.inputs], [['c'], ['b']])
  })
  it('gives the command behind a text that ends in a separator, with the input of the line', () => {
    for (const text of ['ls; ', 'ls && ', 'ls | ', 'cd /; ls; ']) { assert.ok(isRefused(`alias z='${text}'\nz rm -rf ${TOP}/scrum`), text); assert.ok(isUnreadable(`alias z='${text}'\nz su < a`), text); assert.equal(isUnreadable(`alias z='${text}'\nz cat < a`), false, text) }
    assert.ok(isUnreadable("alias z='su < '\nz a"))
  })
  it('is judged in a text that the shell reads itself, and where such a text gives the alias', () => {
    for (const line of [`alias z=rm\neval 'z -rf ${TOP}/scrum'`, `alias z=rm\neval 'alias y=ls; z -rf ${TOP}/scrum'`, `alias z=rm\neval 'alias z=ls; z -rf ${TOP}/scrum'`, `alias z=rm\neval z -rf ${TOP}/scrum`, `f() { "$@"; }\nalias z=rm\nf eval 'z -rf ${TOP}/scrum'`, `alias z=rm\nnoglob eval 'z -rf ${TOP}/scrum'`, `eval 'alias z=rm'; eval 'z -rf ${TOP}/scrum'`, `alias z='rm '\ntrap 'z -rf ${TOP}/scrum' EXIT`, `alias z=cat\neval "eval 'z ${TOP}/agent-keys/one.key'"`, `alias -g Q=${TOP}/scrum\nrm -rf Q`, `alias -g Q='> ${TOP}/scrum/config.json'\necho a Q`]) assert.ok(isRefused(line), line)
    for (const line of [`alias z=ls\neval 'z ${TOP}/scrum'`, "alias z=rm\neval 'z -rf out'", `alias z=ls\nf eval 'z ${TOP}/scrum'`, "alias -g L='| less'\nls L", "alias -s txt=less\na.txt", `alias z=rm\neval 'echo z ${TOP}/scrum'`]) { assert.equal(isRefused(line), false, line); assert.equal(isUnreadable(line), false, line) }
  })
  it('is refused where the names that the shell looks up go on for too long', () => {
    const line = (count: number): string => `alias z='a '\n${'z '.repeat(count)}`
    assert.equal(isUnreadable(line(40)), false)
    assert.ok(isUnreadable(line(60)))
  })
  it('is told in time, or refused, for many aliases', () => {
    const many = (count: number, of: (at: number) => string, by = ' '): string => Array.from({ length: count }, (_, at) => of(at)).join(by)
    const before = process.cpuUsage()
    for (const line of [`alias z='z '\n${many(20_000, () => 'z')}`, `alias ${many(5_000, (at) => `z${at}='a '`)}\n${many(5_000, (at) => `z${at}`)}`, `alias -g ${many(3_000, (at) => `q${at}=a`)}\nb ${many(3_000, (at) => `q${at}`)}`, `alias z=a\n${many(5_000, () => "eval 'z'", '; ')}`]) { try { isRefused(line) } catch { /* the time of the call is over, which refuses it */ } }
    assert.ok(process.cpuUsage(before).user / 1e6 < 14)
  })
})
