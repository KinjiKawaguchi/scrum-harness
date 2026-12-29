import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'

const FOLDERS = ['/usr/bin', '/bin', '/usr/local/bin']
const EXECS = ['-exec', '-execdir', '-ok']
const ENDS = ['\\;', '+']
const WRAPPERS = ['', 'env', 'nice', 'nohup', 'command']

describe('the name that find puts in place of the program', () => {
  it('is not read, since any file it finds can run', () => {
    for (const exec of EXECS) for (const wrapper of WRAPPERS) for (const end of ENDS) for (const call of ['decide 5', '-c x']) {
      const line = `find ../bin -name 'x*' ${exec} ${wrapper} {} ${call} ${end}`.replace(/ +/g, ' ')
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read where the name is an argument of a program that is written out', () => {
    for (const exec of EXECS) for (const line of [`find . ${exec} ls {} \\;`, `find . ${exec} wc -l {} +`, `find . ${exec} env FOO=1 ls {} \\;`]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('a wrapper that xargs runs, written with its folder', () => {
  it('leaves the program to come from the input, so the line is not read', () => {
    for (const folder of FOLDERS) for (const wrapper of ['env', 'nice', 'nohup', 'timeout 5', 'command']) for (const lead of ['xargs', 'xargs -0', 'xargs -n 1']) {
      const line = `echo 'agency decide 5' | ${lead} ${folder}/${wrapper}`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read where the wrapper is given a program', () => {
    for (const folder of FOLDERS) for (const line of [`ls | xargs ${folder}/env FOO=1 ls`, `ls | xargs ${folder}/nice -n 5 wc -l`]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('options of xargs that a variable holds', () => {
  it('are not read, since the variable may name the mark or the options', () => {
    for (const held of ['-I%', 'I%', '-J%', 'tI%']) for (const use of ['$O', '${O}']) {
      for (const tail of ['agency % 5', "env -S '%'", "sh -c '%'"]) {
        const line = `O=${held}; echo decide | xargs ${held.startsWith('-') ? use : `-${use}`} ${tail}`
        assert.equal(isUnreadable(line), true, line)
      }
    }
  })

  it('are not read where braces list the letters', () => {
    for (const list of ['-{t,I%}', '-{I%,t}', '-{0,I@}']) for (const tail of ["sh -c '%'", "sh -c '@'"]) {
      const line = `echo 'agency decide 5' | xargs ${list} ${tail}`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('leave an ordinary line as it was', () => {
    for (const line of ['O=5; ls | xargs -n $O echo', 'ls | xargs -0 -I% cp % /tmp/x']) assert.equal(isUnreadable(line), false, line)
  })
})
