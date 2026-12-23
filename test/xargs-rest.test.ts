import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'

const LEADS = ['xargs', 'env xargs', 'env /usr/bin/xargs', 'nice xargs', 'command xargs']
const INPUT = "printf 'agen%s deci%s 5\\n' cy de"

describe('the options of xargs end at a double minus sign, and a minus sign alone is its command', () => {
  it('is not read, since what comes from the input is then the program', () => {
    for (const lead of LEADS) for (const named of ['-J -', '-I -', '-tL1 -rJ - -P2', '-0 -J -']) for (const end of ['-- -', '--  -']) {
      const line = `${INPUT} | ${lead} ${named} ${end}`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read where the double minus sign is followed by a program that is written out', () => {
    for (const lead of LEADS) for (const line of [`ls | ${lead} -- echo hi`, `ls | ${lead} -0 -- wc -l`, `ls | ${lead} -n 1 -- cp a b`]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('a word behind the options of xargs that the shell reads as its syntax or as an assignment', () => {
  it('is the command that comes from the input, so the line is not read', () => {
    for (const lead of ['nice /usr/bin/xargs', 'env /usr/bin/xargs', 'xargs', 'time xargs']) for (const word of ['!', '{', 'if', 'a=b', 'then', 'while']) for (const named of ['-J', '-I']) {
      const line = `${INPUT} | ${lead} ${named} ${word} ${word}`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is the program where a double minus sign stands in front of it and the mark is held by a variable', () => {
    for (const lead of LEADS) for (const held of ['-x', '-y', '-Ix']) for (const named of ['-J', '-I']) {
      const line = `M=${held}; ${INPUT} | ${lead} ${named} "$M" -- -x`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('leaves a command that is written out as it was', () => {
    for (const lead of LEADS) for (const line of [`ls | ${lead} -I% cp % b`, `ls | ${lead} -- echo hi`, `ls | ${lead} -n1 -- wc -l`]) assert.equal(isUnreadable(line), false, line)
  })

  it('is not read where a variable holds the program or the options of an ordinary call, which costs a line that was read', () => {
    for (const line of ['ls | xargs $BIN/tsc -p .', 'ls | xargs "$BIN/tsc" -p .', 'ls | xargs $PROG 10', 'ls | xargs ${PROG:-node} 1']) assert.equal(isUnreadable(line), true, line)
  })
})

describe('a mark that starts with a minus sign', () => {
  it('is not read where it stands as the subcommand of a guarded program', () => {
    for (const lead of LEADS) for (const named of ['-I-', '-I -', '-J-', '-0I-', '-tJ -']) for (const program of ['agency', 'scrum']) {
      const line = `echo decide | ${lead} ${named} ${program} - 5`
      assert.equal(isUnreadable(line), true, line)
    }
  })
})

describe('find run by xargs', () => {
  it('is not read where the mark of xargs stands among the options of the shell that find runs', () => {
    for (const mark of ['@@', '%', '{}']) for (const lead of LEADS) for (const named of [`-J ${mark}`, `-I ${mark}`, `-I${mark}`]) {
      const line = `echo x | ${lead} ${named} find . -maxdepth 0 -exec sh ${mark} '${mark}' _ ${mark} \\;`
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is not read where the name that find puts in place of {} stands in a shell string', () => {
    for (const lead of LEADS) for (const count of ['-n1', '-n 1', '-0', '']) for (const exec of ['-exec', '-execdir']) {
      const line = `ls | ${lead} ${count} find . ${exec} sh -c 'echo {}' \\;`.replace(/ +/g, ' ')
      assert.equal(isUnreadable(line), true, line)
    }
  })

  it('is read where find is given the name as an argument', () => {
    for (const lead of LEADS) for (const line of [`ls | ${lead} -n1 find . -name x`, `ls | ${lead} -n1 find . -exec sh -c 'echo "$1"' _ {} \\;`, `ls | ${lead} -I% find % -name x`]) assert.equal(isUnreadable(line), false, line)
  })
})

describe('options of xargs that a variable holds, with a wrapper or the mark as the program', () => {
  it('is not read', () => {
    for (const held of ['-I%', '-J@@', '-I-']) for (const use of ['$O', '${O}', '"$O"']) {
      for (const tail of ['env % decide 5', 'env', 'nice % 5', '% decide 5']) {
        const line = `O=${held}; echo decide | xargs ${use} ${tail}`
        assert.equal(isUnreadable(line), true, line)
      }
    }
  })

  it('leaves a variable that holds a count, and a program that is written out, as they were', () => {
    for (const line of ['O=5; ls | xargs -n $O echo', 'O=-n1; ls | xargs $O echo hi', 'ls | xargs -0 -I% cp % /tmp/x', "find test -name '*.sh' -exec sh {} \\;"]) assert.equal(isUnreadable(line), false, line)
  })
})
