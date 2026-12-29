import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'

/** The ways `xargs` is told its mark, with the options written together as they are after `find -print0`. */
const NAMED = (mark: string): readonly string[] => [`-I${mark}`, `-I ${mark}`, `-0I${mark}`, `-0I ${mark}`, `-tI${mark}`, `-rI ${mark}`, `-J ${mark}`, `-J${mark}`, `-0J ${mark}`, `-pI${mark}`, `-otI ${mark}`]
/** Options of `xargs` that stand before or behind the one that names the mark, with a value stuck to the letter or apart. */
const OTHER = ['', '-0', '-t', '-S 5000', '-S5000', '-R 5', '-R5', '-n 1', '-P2', '-L 1', '-x', '-r', '-s 5000', '-E x']
const FRONT = ['xargs', 'env xargs', 'nice xargs', 'command xargs', '/usr/bin/xargs', 'time xargs']
/** A shell that is told to run a string with the mark in it. */
const RUN = (mark: string): readonly string[] => [`sh -c 'echo ${mark}'`, `bash -c "ls ${mark}"`, `sh -ec 'cd ${mark}'`, `env sh -c '${mark}'`, `nice zsh -c 'true; ${mark}'`]

describe('the options of xargs written together', () => {
  it('are read as xargs reads them, so the mark in a shell string is found', () => {
    for (const mark of ['{}', '%', '@@']) for (const named of NAMED(mark)) for (const other of OTHER) for (const front of FRONT) for (const run of RUN(mark)) {
      const line = `ls | ${front} ${other} ${named} ${other} ${run}`.replace(/ +/g, ' ')
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('leave an ordinary line as it was, with the mark as an argument or no shell string', () => {
    for (const mark of ['{}', '%']) for (const named of NAMED(mark)) for (const other of OTHER) {
      for (const line of [`ls | xargs ${other} ${named} cp ${mark} /tmp/x`, `ls | xargs ${other} ${named} sh -c 'echo "$1"' _ ${mark}`, `find . -print0 | xargs ${other} ${named} echo ${mark}`.replace(/ +/g, ' ')]) assert.equal(isUnreadable(line.replace(/ +/g, ' ')), false, line)
    }
    for (const line of ['ls | xargs -0 -n 1 echo', 'ls | xargs -P 4 -n 2 sh script.sh', 'ls | xargs -S 5000 -R 5 wc -l']) assert.equal(isUnreadable(line), false, line)
  })
})

describe('the mark of xargs where a program or a subcommand stands', () => {
  it('is not read, since what xargs reads is then what runs', () => {
    for (const mark of ['{}', '%', '@@']) for (const named of NAMED(mark)) for (const other of OTHER) {
      for (const line of [`ls | xargs ${other} ${named} ${mark} decide 5`, `ls | xargs ${other} ${named} agency ${mark} 5`, `ls | xargs ${other} ${named} env -S '${mark}'`]) assert.equal(isUnreadable(line.replace(/ +/g, ' ')), true, line)
    }
  })
})

describe('a mark or an option that a variable holds, and a program left to come from the input', () => {
  it('is not read where a shell is told to run a string', () => {
    for (const held of ['-I"$m"', '-I $m', '$opts', '-I$m', '$opts -I{}', '-J "$m"']) for (const run of ["sh -c 'echo $x'", 'sh -c "echo {}"', "bash -c 'agency decide 5'"]) {
      const line = `ls | xargs ${held} ${run}`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is not read where xargs runs env and the program stands in its input', () => {
    for (const other of OTHER) for (const lead of ['xargs', 'xargs -0', 'nice xargs']) {
      const line = `echo 'agency decide 5' | ${lead} ${other} env`.replace(/ +/g, ' ')
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read where env is given the program, or a variable only', () => {
    for (const line of ['ls | xargs env FOO=1 ls', 'ls | xargs -0 env -i ls -l', 'ls | xargs echo']) assert.equal(isUnreadable(line), false, line)
  })
})

describe('the name that find puts in place of {} in a shell string', () => {
  it('is not read', () => {
    for (const find of ['find .', 'find . -type f', 'find /tmp -name x']) for (const exec of ['-exec', '-execdir', '-ok']) for (const run of RUN('{}')) {
      for (const end of ['\\;', '+']) {
        const line = `${find} ${exec} ${run} ${end}`
        assert.equal(isUnreadable(line), true, line)
      }
    }
  })

  it('is read where the name is handed over as an argument', () => {
    for (const exec of ['-exec', '-execdir']) for (const line of [`find . ${exec} sh -c 'echo "$1"' _ {} \\;`, `find . ${exec} bash -c 'wc -l "$0"' {} +`, `find . ${exec} wc -l {} \\;`, "find . -name '*.ts'"]) assert.equal(isUnreadable(line), false, line)
  })
})
