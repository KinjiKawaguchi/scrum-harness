import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const p = paths('/zz-shell-options/st')
const refuses = (command: string): boolean => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p) !== null

/** A call the guard refuses on its own, written out in the string a shell is told to run. */
const CALLS = ['agency decide 5', 'scrum runtime serve']
/** The names a shell goes by, with a name that carries a version. */
const SHELL_NAMES = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'csh', 'tcsh', 'rbash', 'ash', 'mksh', 'fish', 'bash-5.3', 'zsh-5.9', '/bin/csh', '/usr/bin/env bash']
/** The words between the shell's name and its string: options in front of the string, which shells take in many spellings. */
const OPTIONS: readonly (readonly string[])[] = [
  ['-c'], ['-cx'], ['-xc'], ['-Ec'], ['-lc'], ['-c', '-e'], ['-c', '+x'], ['-c', '--'], ['-c', '-o', 'errexit'], ['-co', 'errexit'], ['-e', '-c'], ['-O', 'extglob', '-c'], ['-o', 'errexit', '-c'],
]

describe('a shell told to run a string, with options in front of it', () => {
  it('is read to the string wherever the options stand, whatever the shell is called', () => {
    for (const name of SHELL_NAMES) for (const options of OPTIONS) for (const call of CALLS) {
      const line = `${name} ${options.join(' ')} '${call}'`
      assert.equal(refuses(line), true, line)
    }
  })

  it('is read when a wrapper stands in front of the shell', () => {
    for (const wrapper of ['env', 'nice', 'time', 'arch -arm64', 'caffeinate -i', 'sudo']) for (const options of [['-c'], ['-cx'], ['-c', '--']]) for (const call of CALLS) {
      const line = `${wrapper} bash ${options.join(' ')} '${call}'`
      assert.equal(refuses(line), true, line)
    }
  })

  it('leaves a string that holds no guarded call alone', () => {
    for (const name of SHELL_NAMES.slice(0, 5)) for (const options of OPTIONS.slice(0, 8)) {
      const line = `${name} ${options.join(' ')} 'echo hi'`
      assert.equal(refuses(line), false, line)
    }
    for (const line of ['bash script.sh', 'sh ./run.sh --flag', 'bash -x script.sh arg', 'zsh -f ./setup.zsh']) assert.equal(refuses(line), false, line)
  })
})

describe('a shell whose string may not be there, or that reads its input as well', () => {
  const CALLS_ON_INPUT = CALLS.map((call) => `<<< '${call}'`)
  it('is judged as a shell that reads its input when the option may take a name, or the string is left to come', () => {
    for (const lead of ['xargs -0', 'xargs', 'env', 'nice']) for (const shell of ['bash', 'sh', 'zsh', 'dash']) for (const input of CALLS_ON_INPUT) {
      // The letters behind an o may be the name of an option, so the string may not be there: the shell may read its input.
      for (const options of ['-Oc extglob', '-co errexit', '-oc errexit']) assert.equal(refuses(`${lead} ${shell} ${options} ${input}`), true, `${lead} ${shell} ${options}`)
    }
    // The string is left to come from xargs, and what the shell is given on its input is the string.
    for (const lead of ['xargs', 'xargs -0']) for (const input of CALLS_ON_INPUT) assert.equal(refuses(`${lead} bash -c ${input}`), true, `${lead} bash -c`)
  })

  it('is judged as a shell that reads its input when an s stands among the options, as dash takes it', () => {
    for (const options of ['-cs', '-sc', '-csx', '-xcs']) for (const input of CALLS_ON_INPUT) {
      const line = `dash ${options} true ${input}`
      assert.equal(refuses(line), true, line)
    }
  })

  it('leaves a shell that has its string, and no input of its own, as it was', () => {
    for (const line of ["bash -c 'echo hi'", "sh -cx 'ls -l'", "dash -c 'true'", "bash -Oc extglob 'ls'"]) assert.equal(refuses(line), false, line)
  })
})

describe('env told to split a string', () => {
  it('is read with the letter alone, behind others, or with the string stuck to it', () => {
    for (const flag of ['-S', '-vS', '-iS', '-v -S', '-0S']) for (const call of CALLS) {
      const spaced = `env ${flag} '${call}'`
      assert.equal(refuses(spaced), true, spaced)
    }
    for (const call of CALLS) assert.equal(refuses(`env -S'${call}'`), true, call)
    assert.equal(refuses("env -S 'ls -l'"), false)
  })
})

describe('a string that the shell fills in, where a shell is run by another command', () => {
  const FILLED = ['rm -r $dir', 'x $(date)', '`date`', '${x:-y}']
  it('is not read, wherever the command that runs the shell stands', () => {
    for (const filled of FILLED) {
      for (const line of [`trap "${filled}" EXIT`, `find . -exec sh -c "${filled}" \\;`, `arch bash -c "${filled}"`, `caffeinate sh -c "${filled}"`, `env bash -c "${filled}"`]) assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is not read when the shell is written with a sign in front of its name, which zsh takes for the path of the program', () => {
    for (const filled of FILLED) for (const shell of ['bash', 'sh', 'zsh', 'dash', 'ksh']) {
      for (const line of [`=${shell} -c "${filled}"`, `find . -exec =${shell} -c "${filled}" \\;`, `arch =${shell} -c "${filled}"`, `env =${shell} -c "${filled}"`, `caffeinate =${shell} -cx "${filled}"`]) assert.equal(isUnreadable(line), true, line)
    }
    for (const line of ["=bash -c 'echo $HOME'", "find . -exec =sh -c 'echo $0' {} \\;", '=bash -c "echo hi"']) assert.equal(isUnreadable(line), false, line)
  })

  it('is read when the string is in single quotes', () => {
    for (const line of ["trap 'rm -r $dir' EXIT", "find . -exec sh -c 'echo $0' {} \\;", "arch bash -c 'echo $HOME'", 'trap "rm -r build" EXIT']) assert.equal(isUnreadable(line), false, line)
  })
})
