import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const p = paths(join(mkdtempSync(join(tmpdir(), 'scrum-ends-')), 'scrum'))
const refuses = (command: string): boolean => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p) !== null

/** A call the guard refuses on its own, behind the part that the shells read to different ends. */
const CALLS = ['agency decide 5', 'scrum runtime serve']

describe('arithmetic between double quotes that a parameter in it ends differently in the shells', () => {
  it('is not read where the parameter holds a closing or an opening parenthesis', () => {
    for (const operator of ['#', '##', '%', '%%']) for (const inner of ['((a', '))', ')', '(']) for (const call of CALLS) {
      const line = `false && echo "$((\${x${operator}))$(echo "\${x%${inner}}")}(())"; ${call} #"`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is read as it was where the arithmetic is plain', () => {
    for (const line of ['echo "$((1 + 2))" ; ls', 'echo "$((a * (b + 1)))"', 'x=$(( ${y:-3} + 1 )) ; echo "$x"']) assert.equal(refuses(line), false, JSON.stringify(line))
  })
})

describe('the last line of a here-document in a substitution, with something behind the delimiter', () => {
  it('is not read where the line starts with the delimiter and goes on to the parenthesis', () => {
    for (const delimiter of ['E', 'END', 'EOF']) for (const behind of [' )', 'x)', ' x)', '\t)', '  )']) for (const call of CALLS) {
      const line = `echo "$(cat <<${delimiter}\na\n${delimiter}${behind}"; ${call}\n${delimiter}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is read where the last line stands alone', () => {
    for (const line of ['echo "$(cat <<E\na\nE\n)"; ls', "git commit -m \"$(cat <<'EOF'\nfix: one\nEOF\n)\""]) assert.equal(refuses(line), false, JSON.stringify(line))
  })
})

describe('a process substitution that stands in a parameter', () => {
  it('is not read, since zsh and bash 5.3 run it', () => {
    for (const opener of ['<(', '=(', '>(']) for (const operator of [':-', ':+', ':=', '-', '+', '=', '#', '%']) for (const call of CALLS) {
      const line = `echo $(echo \${x${operator}${opener}}); ${call}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is not read with a comment behind the call that closes the parameter and the substitution after it', () => {
    for (const opener of ['<(', '=(']) for (const operator of [':-', ':+', ':=', '-', '+', '=', '#', '%']) for (const call of CALLS) {
      const line = `echo $(echo \${x${operator}${opener}}); ${call} # )}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is not read in arithmetic that nests parameters, a substitution and a bracket', () => {
    const parts = ['"$((', '$((${x:=${x/a}))}', '$(($[;]))', '))', '())', '"']
    for (const call of CALLS) for (const separator of [' ; ', ' && ']) {
      const line = `false && echo ${parts.join('')}${separator}${call}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is read as it was where the parameter holds no such opener', () => {
    for (const line of ['echo ${x:-a} ; ls', 'echo ${x:-(a)} ; ls', 'echo ${x:=b} ; ls', 'diff <(ls a) <(ls b)']) assert.equal(refuses(line), false, JSON.stringify(line))
  })
})
