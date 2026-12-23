import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'sr-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const file = configPath(p.dir)

/** The operators that copy a descriptor or close one: no file is named, and the command goes on as it was. */
const DESCRIPTOR_OPERATORS: readonly string[] = ['<&-', '<&0', '<& 0', '<&0-', '0<&-', '3<&0', '3<&-', '>&-', '>&1', '>& 1', '1>&-', '2>&1', '2>& 1', '3>&1-', '>&1-']
/** The operators that name a file, as the shells read them, after which the next word is that file. */
const FILE_OPERATORS: readonly string[] = ['>', '>>', '>|', '&>', '>& ', '>&', '<>', '2>', '>\\\n', '> \\\n']
/** The operators of which bash and zsh differ in what they take for a part of them: the line is not read. */
const SHELL_DEPENDENT_OPERATORS: readonly string[] = ['>!', '>>!', '>&!', '&>!', '>>&', '>>&!', '&>>!', '>&|', '<&!', '<&|']
const PROGRAMS: readonly string[] = ['agency', '\u0073crum']

describe('the words and files of a command with a redirection that copies or closes a descriptor', () => {
  it('leave the command as it was: the descriptor is not a word, and no file is named', () => {
    for (const operator of DESCRIPTOR_OPERATORS) {
      const [command] = simpleCommands(`agency ${operator} decide 5`)
      assert.deepEqual(command?.words, ['agency', 'decide', '5'], operator)
      assert.deepEqual([command?.redirects, command?.inputs ?? []], [[], []], operator)
    }
  })

  it('take a quoted descriptor for the file that it is, and not for the end of the command', () => {
    for (const operator of ['>&', '>& ', '<&']) {
      const [command] = simpleCommands(`agency ${operator}"1" decide 5`)
      assert.deepEqual(command?.words, ['agency', 'decide', '5'], operator)
      assert.equal(simpleCommands(`agency ${operator}"1" decide 5`).length, 1, operator)
    }
  })

  it('name the file that follows `>&` when it is not a descriptor, and the file of `<&` the same way', () => {
    assert.deepEqual(simpleCommands('echo x >& out.txt')[0]?.redirects, ['out.txt'])
    assert.deepEqual(simpleCommands('echo x >&out.txt')[0]?.redirects, ['out.txt'])
    assert.deepEqual(simpleCommands('cat <& in.txt')[0]?.inputs, ['in.txt'])
  })

  it('are not read when more is glued to the descriptor, since the shells differ in whether that is a file name', () => {
    for (const operator of ['>&', '<&', '2>&', '>& ']) for (const glued of ['1foo', '-x', '0abc', '1-x', '12a']) {
      assert.equal(isUnreadable(`echo x ${operator}${glued} out.txt`), true, `${operator}${glued}`)
    }
  })

  it('count a descriptor written before the operator as no word, for an input as for an output', () => {
    for (const operator of ['0<&-', '3<&0', '2>&1', '1>&-']) assert.deepEqual(simpleCommands(`a ${operator} b`)[0]?.words, ['a', 'b'], operator)
  })
})

describe('a redirection between the words of a command', () => {
  it('does not hide a signing subcommand of the agency CLI or of the harness', () => {
    for (const program of PROGRAMS) for (const operator of [...DESCRIPTOR_OPERATORS, '>&"1"', '<&"0"']) {
      const subcommand = program === 'agency' ? 'decide 5' : 'runtime status'
      for (const command of [`${program} ${operator} ${subcommand}`, `env A=1 ${program} ${operator} ${subcommand}`, ...(program === 'agency' ? [`${program} --org acme ${operator} ${subcommand}`] : [])]) {
        assert.match(guarded(command) ?? '', program === 'agency' ? /signs with a key/ : /runtime command/, command)
      }
    }
  })

  it('does not hide the write of a file that the harness guards', () => {
    for (const program of ['tee', 'cp f', 'rm', 'mv f', 'touch']) for (const operator of [...DESCRIPTOR_OPERATORS, '>&"1"', '<&"0"']) {
      assert.notEqual(guarded(`${program} ${operator} ${file}`), null, `${program} ${operator}`)
      assert.notEqual(guarded(`echo x | ${program} ${operator} ${file}`), null, `${program} ${operator} after a pipe`)
    }
  })

  it('does not hide the file that is written by the redirection itself, with or without a blank, or a break, before it', () => {
    for (const operator of FILE_OPERATORS) for (const gap of ['', ' ', '\t', ' \\\n']) {
      assert.notEqual(guarded(`echo x ${operator}${gap}${file}`), null, JSON.stringify(`${operator}${gap}`))
    }
  })

  it('is not read where the shells differ: the line is unreadable', () => {
    for (const operator of SHELL_DEPENDENT_OPERATORS) for (const command of [`echo x ${operator} out.txt`, `agency ${operator} out.txt status`, `echo x ${operator}${file}`]) {
      assert.equal(isUnreadable(command), true, command)
    }
  })
})

describe('the lines that use a redirection of a descriptor and touch nothing guarded', () => {
  it('are let through', () => {
    for (const command of ['ls 2>&1', 'ls >&2', 'ls 2>&1 | head -n 3', 'make >& build.log', 'make &> build.log', 'cat <&0', 'cat <&- ', 'echo a >&2; echo b', 'agency status 2>&1', 'agency --help >& /dev/null', 'agency <&- status', 'cp a <&- b']) {
      assert.equal(guarded(command), null, command)
      assert.equal(isUnreadable(command), false, command)
    }
  })
})
