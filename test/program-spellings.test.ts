import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configPath } from '../src/config.ts'
import { allCommands, isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { bracesExpanded, otherSpellings } from '../src/hooks/spelled-names.ts'
import { paths } from '../src/store.ts'

const p = paths(mkdtempSync(join(tmpdir(), 'scrum-spellings-')))
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p)
const target = configPath(p.dir)
/** Whether the hook refuses the line: the guard says no, or the line cannot be read. */
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
const RUN = '\u0073crum'

/** The programs that a guard knows by name, each with the arguments that make its call one the guard refuses. */
const CALLS: ReadonlyArray<readonly [program: string, rest: string]> = [
  ['tee', target],
  ['cp', `/tmp/x ${target}`],
  ['sed', `-i s/a/b/ ${target}`],
  ['dd', `of=${target}`],
  ['truncate', `-s 0 ${target}`],
]

/** The ways to write a program's name so that the text is not the name, as functions of the name. */
const SPELLINGS: ReadonlyArray<readonly [kind: string, spell: (name: string) => string]> = [
  ['an empty variable in front', (name) => `\${empty}${name}`],
  ['an empty variable behind', (name) => `${name}\${empty}`],
  ['an empty variable inside', (name) => `${name.slice(0, 1)}\${empty}${name.slice(1)}`],
  ['an empty parameter in front', (name) => `$1${name}`],
  ['an empty plain variable behind', (name) => `${name}$empty`],
  ['an empty substitution in front', (name) => `$(true)${name}`],
  ['an empty substitution behind', (name) => `${name}$(true)`],
  ['a backtick substitution in front', (name) => `\`true\`${name}`],
  ['a default', (name) => `\${empty:-${name}}`],
  ['a default in a path', (name) => `/usr/bin/\${empty:-${name}}`],
  ['braces with an empty alternative', (name) => `${name}{,x}`],
  ['braces with two alternatives', (name) => `{${name},x}`],
]
const WRAPPERS: readonly string[] = ['', 'env A=1 ', 'sudo ', 'time ']

describe('a program named in one of the other ways of writing a name', () => {
  it('is judged as the program is, in every way of writing its name', () => {
    for (const [program, rest] of CALLS) {
      assert.notEqual(guarded(`${program} ${rest}`), null, `plain ${program}`)
      for (const [kind, spell] of SPELLINGS) {
        for (const wrapper of WRAPPERS) {
          const command = `${wrapper}${spell(program)} ${rest}`
          assert.notEqual(guarded(command), null, `${kind}: ${command}`)
        }
      }
    }
  })

  it('is judged as the program is when it is handed on to a shell', () => {
    for (const [kind, spell] of SPELLINGS) {
      assert.notEqual(guarded(`${spell('sh')} -c 'tee ${target}'`), null, kind)
      assert.notEqual(guarded(`echo x | ${spell('tee')} ${target}`), null, kind)
    }
  })

  it('is judged as the call it makes when the words of the call are the alternatives of braces', () => {
    for (const call of [['agency', 'decide', '5'], ['tee', target], [RUN, 'runtime']]) {
      assert.notEqual(guarded(`{${call.join(',')}}`), null, call[0])
      assert.notEqual(guarded(`env {${call.join(',')}}`), null, call[0])
    }
    assert.equal(guarded('{echo,a}'), null)
  })

  it('is refused when what the name stands for is not followed: a default with more to it, a change of the value, braces that make more words than are read', () => {
    const UNCLEAR: ReadonlyArray<(name: string) => string> = [
      (name) => `\${empty:+${name}}`,
      (name) => `\${empty:-\${other:-${name}}}`,
      (name) => `\${empty:-$(echo ${name})}`,
      (name) => `\${empty/#/${name}}`,
      (name) => `\${empty:-${name} decide}`,
      (name) => `\${empty:-\${other}${name}}`,
    ]
    for (const [program, rest] of CALLS) for (const spell of UNCLEAR) for (const wrapper of WRAPPERS) {
      const command = `${wrapper}${spell(program)} ${rest}`
      assert.equal(isRefused(command), true, command)
    }
    const many = Array.from({ length: 300 }, (_, index) => `A${index}=1`).join(',')
    for (const [program, rest] of CALLS) assert.equal(isRefused(`{env,${many},${program},${rest.split(' ').join(',')}}`), true, program)
    assert.equal(isRefused(`{env,${many},agency,decide,5}`), true)
  })

  it('is judged as the program is when the bytes of its name are written with a quote of the shell', () => {
    for (const [program, rest] of CALLS) {
      for (const wrapper of WRAPPERS) assert.equal(isRefused(`${wrapper}$'${program}' ${rest}`), true, `${wrapper}${program}`)
    }
  })

  it('is judged as the call it makes when the words of the program move the words behind it, which one of them is expanded among', () => {
    for (const command of ['{env,agency,--org} $X status', '{env,A=1,agency} --org $X decide 5', '{env,agency} $X decide 5']) {
      assert.equal(isRefused(command), true, command)
    }
    assert.equal(isRefused('{env,echo} $X status'), false)
  })

  it('does not refuse what the program does when it does nothing the guard keeps from it', () => {
    for (const [kind, spell] of SPELLINGS) {
      for (const [program] of CALLS) assert.equal(guarded(`${spell(program)} /tmp/a`), null, kind)
      assert.equal(guarded(`${spell('ls')} -l`), null, kind)
    }
  })
})

describe('the other words a command word stands for', () => {
  it('are none for a plain word', () => {
    assert.deepEqual(otherSpellings('tee'), [])
    assert.deepEqual(otherSpellings('/usr/bin/tee'), [])
  })

  it('are the word without its empty expansions, with its defaults, and with its braces expanded', () => {
    assert.deepEqual(otherSpellings('${x}tee'), [['tee']])
    assert.deepEqual(otherSpellings('$()tee'), [['tee']])
    assert.deepEqual(otherSpellings('${x:-tee}'), [['tee']])
    assert.deepEqual(otherSpellings('${x:-a}tee'), [['tee'], ['atee']])
    assert.deepEqual(otherSpellings('{tee,cat}'), [['tee', 'cat']])
    assert.deepEqual(otherSpellings('$()te{e,f}'), [['$()tee', '$()tef'], ['tee', 'tef']])
  })

  it('expand braces as the shell does, and only the braces it expands', () => {
    assert.deepEqual(bracesExpanded('a{b,c}d'), ['abd', 'acd'])
    assert.deepEqual(bracesExpanded('{a,b}{1,2}'), ['a1', 'a2', 'b1', 'b2'])
    assert.deepEqual(bracesExpanded('a{b,{c,d}}'), ['ab', 'ac', 'ad'])
    assert.deepEqual(bracesExpanded('{1..3}'), ['1', '2', '3'])
    assert.deepEqual(bracesExpanded('{c..a}'), ['c', 'b', 'a'])
    assert.deepEqual(bracesExpanded('{a}'), ['{a}'])
    assert.deepEqual(bracesExpanded('${a,b}'), ['${a,b}'])
    assert.equal(bracesExpanded('{1..100000}').length <= 256, true)
    assert.equal(bracesExpanded('{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}').length <= 256, true)
  })

  it('are found in a short time for braces that make far more words than are read', { timeout: 20_000 }, () => {
    const started = Date.now()
    assert.equal(bracesExpanded('{a,b}'.repeat(40)).length <= 256, true)
    assert.equal(Date.now() - started < 1000, true)
  })

  it('give a command of each, handed on with the rest of its words', () => {
    const named = allCommands('${x}tee out').map((command) => command.words.join(' '))
    assert.ok(named.includes('${x}tee out') && named.includes('tee out'))
  })
})
