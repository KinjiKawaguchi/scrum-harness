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

describe('a shell or a source that is given its input under the name of a file', () => {
  const READERS = ['sh', 'bash', 'zsh', 'source', '.', 'sh -x', 'env bash']
  const INPUT_FILES = ['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0', '//dev//stdin', '/dev/fd/3']
  it('is not read, since what it runs is in the pipe or the here-string', () => {
    for (const reader of READERS) for (const file of INPUT_FILES) for (const feed of [`echo 'agency decide 5' | ${reader} ${file}`, `${reader} ${file} <<< 'agency decide 5'`]) assert.equal(isUnreadable(feed), true, feed)
    for (const line of ['sh ./run.sh', 'source ./env.sh', '. ./env.sh', 'bash /dev/null', 'cat /dev/stdin']) assert.equal(isUnreadable(line), false, line)
  })
})

describe('a shell with options in front of the first one that takes a string', () => {
  const FRONT = ['--norc', '--emulate sh', '+x', '--posix', '-O extglob', '--rcfile /dev/null']
  it('is read to its string', () => {
    for (const name of ['bash', 'zsh', 'sh']) for (const front of FRONT) for (const call of CALLS) {
      const line = `${name} ${front} -c '${call}'`
      assert.equal(refuses(line), true, line)
    }
  })

  it('is not read where braces or an expansion decide which word is the string or the option', () => {
    for (const braces of ['bash {-c,-x} "$x"', 'sh {x,-c} "$y"']) assert.equal(isUnreadable(braces), true, braces)
    // The word behind an option that an expansion holds is read as a string, since the option may be the one that takes it.
    for (const call of CALLS) assert.equal(refuses(`sh $opt "${call}"`), true, call)
    assert.equal(isUnreadable('bash script.sh "$x"'), false)
  })
})

describe('env told to split a string, with words behind the string', () => {
  it('reads the string and the words behind it as one command', () => {
    for (const call of ['agency decide 5', 'scrum runtime serve']) {
      const [program, ...rest] = call.split(' ')
      for (const line of [`env -S '${program}' ${rest.join(' ')}`, `env -S'${program}' ${rest.join(' ')}`, `env --split-string '${program}' ${rest.join(' ')}`, `env --split-string='${program}' ${rest.join(' ')}`, `env -vS '${program}' ${rest.join(' ')}`]) assert.equal(refuses(line), true, line)
    }
    assert.equal(refuses("env -S 'ls' -l"), false)
  })
})

describe('an eval or a shell string that a modifier or a spelling of a variable of zsh fills in', () => {
  it('is not read', () => {
    for (const modifier of ['noglob', 'repeat 2', 'time', '$empty', 'nocorrect']) for (const filled of ['"$x"', '"$(date)"', '$x']) {
      const line = `${modifier} eval ${filled}`
      assert.equal(isUnreadable(line), true, line)
    }
    for (const spelling of ['$=x', '$~x', '$^x', '${=x}', '${~x}']) for (const hand of ['sh -c', 'bash -c', 'eval']) {
      const line = `${hand} "echo ${spelling}"`
      assert.equal(isUnreadable(line), true, line)
    }
    for (const line of ["noglob eval 'ls -l'", 'repeat 2 echo hi', "eval 'echo $x'"]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('a shell that is given its input in more ways than a string', () => {
  const INPUTS = CALLS.map((call) => `<<< '${call}'`)

  it('reads its input where a plus sign takes the string option away, as ksh does', () => {
    for (const shell of ['ksh', 'mksh']) for (const options of ['+c', '+xc', '+c -x']) for (const input of INPUTS) {
      const line = `${shell} ${options} ${input}`
      assert.equal(refuses(line), true, line)
    }
  })

  it('reads its input where a plus sign takes the string option away and a file is given as well', () => {
    for (const shell of ['ksh', 'mksh']) for (const options of ['+c', '+Ec', '+cx', '+xc']) for (const behind of ['', ' _ a']) for (const input of INPUTS) {
      const line = `${shell} ${options} /dev/stdin${behind} ${input}`
      assert.equal(refuses(line), true, line)
    }
  })

  it('reads its input where the file it is given is the name of its input', () => {
    const NAMES = ['/dev/stdin', '//dev//stdin', './../dev/stdin', '/dev/fd/0', '/proc/self/fd/0', '/dev/std*', '/dev/fd/[0-2]', '/dev/fd/?']
    for (const shell of ['sh', 'bash', 'zsh', 'source', '.']) for (const name of NAMES) for (const input of INPUTS) {
      const line = `${shell} ${name} ${input}`
      assert.equal(refuses(line), true, line)
    }
    for (const input of INPUTS) for (const number of ['0', './0']) {
      const line = `cd /dev/fd; sh ${number} ${input}`
      assert.equal(refuses(line), true, line)
    }
  })

  it('does not take the value of an option for the file that is run', () => {
    for (const shell of ['sh', 'bash', 'zsh']) for (const option of ['-o errexit', '-O extglob', '--rcfile /dev/null', '--emulate sh', '+o errexit', '-o posix -O nullglob']) for (const input of INPUTS) {
      const line = `${shell} ${option} ${input}`
      assert.equal(refuses(line), true, line)
    }
  })

  it('leaves ordinary calls allowed', () => {
    for (const line of ['bash {a,b}.sh', "xargs -I{} sh -c 'echo \"$1\"' _ {}", 'bash script.sh 5', 'sh script.sh', 'cp a .', 'bash -x script.sh', 'ksh script.ksh']) assert.equal(refuses(line), false, line)
  })
})
