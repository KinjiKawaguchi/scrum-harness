import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const p = paths(join(mkdtempSync(join(tmpdir(), 'scrum-unclear-')), 'scrum'))
const refuses = (command: string): boolean => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p) !== null

/** What stands after the quoted part on the same line: a call the guard refuses on its own. */
const CALLS = ['agency decide 5', 'scrum runtime serve']
const LINE_BREAK = '\n'

/** How the shells end a here-document that stands in a substitution: the last line alone, or not. Each ending but the first leaves the rest of the line to be read as commands in bash. */
const HEREDOC_ENDINGS: readonly { readonly body: string; readonly isClear: boolean }[] = [
  { body: `a${LINE_BREAK}E${LINE_BREAK})`, isClear: true },
  { body: `a`, isClear: false },
  { body: `a${LINE_BREAK}E)`, isClear: false },
  { body: `a\\${LINE_BREAK}E${LINE_BREAK})`, isClear: false },
]

describe('a here-document in a substitution', () => {
  it('is read when its last line stands alone and the parenthesis is on the next line', () => {
    for (const open of ['cat <<E', 'cat <<-E', "cat <<'E'", 'cat <<"E"']) {
      const line = `echo $(${open}${LINE_BREAK}a${LINE_BREAK}E${LINE_BREAK}); echo done`
      assert.equal(isUnreadable(line), false, JSON.stringify(line))
    }
    assert.equal(refuses(`git commit -m "$(cat <<'EOF'${LINE_BREAK}a message${LINE_BREAK}EOF${LINE_BREAK})"`), false)
  })

  it('makes the line one that is not read where the shells end it at different places', () => {
    for (const ending of HEREDOC_ENDINGS.filter((one) => !one.isClear)) for (const open of ['cat <<E', 'cat <<-E']) for (const call of CALLS) {
      const line = `echo $(${open}${LINE_BREAK}${ending.body}); ${call}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })
})

describe('arithmetic with a quote or a comment sign in it', () => {
  it('makes the line one that is not read where zsh and bash end the arithmetic at different places', () => {
    for (const [open, close] of [['((', '))'], ['$((', '))'], ['$[', ']']] as const) for (const quote of ["'", '"']) for (const call of CALLS) {
      const line = `${open}${quote}${close}; ${call} #${quote}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is read between double quotes as it is outside them', () => {
    for (const call of CALLS) {
      assert.equal(refuses(`echo "$(echo "$((1 # ))")"; ${call}`), true, call)
      assert.equal(refuses(`echo "$((1 + 2))" "$[3 * 4]"; ${call}`), true, call)
    }
    for (const line of ['echo "$((1 + 2))"', 'echo $((1 + 2)) "$[3 * 4]"', 'echo "$(( x * 2 ))" > notes.txt']) assert.equal(refuses(line), false, line)
  })
})

describe('commands in a parameter, as bash 5.3 runs them', () => {
  const OPENERS = ['${ ', '${| ', `\${${LINE_BREAK}`, '${\t']
  it('makes the line one that is not read, in quotes or not', () => {
    for (const opener of OPENERS) for (const quote of ['"', '']) for (const call of CALLS) {
      const line = `echo ${quote}${opener}${call}; }${quote}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('leaves an ordinary parameter, also one with a space inside the braces of an operator, alone', () => {
    for (const line of ['echo "${x}"', 'echo "${x:-a b}"', 'echo ${x:-"a b"}', 'echo "${#x} ${x%.*} ${x/a/b}"', 'echo "${x:+ y }"']) assert.equal(refuses(line), false, line)
  })

  it('is what the first bash in the search path runs when it is 5.3 or later', (t) => {
    const version = spawnSync('bash', ['--version'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout.match(/version (\d+)\.(\d+)/)
    const isRecent = version !== null && (Number(version[1]) > 5 || (Number(version[1]) === 5 && Number(version[2]) >= 3))
    if (!isRecent) {
      t.skip('this bash does not run commands in a parameter')
      return
    }
    const ran = spawnSync('bash', ['-c', 'echo "${ echo seen; }"'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
    assert.equal(ran.stdout.trim(), 'seen')
  })
})

describe('a parameter or a backtick that the shells do not end at the same place', () => {
  it('makes the line one that is not read: an operator with a parenthesis behind it, and a backtick nothing closes', () => {
    for (const operator of [':=', '=']) for (const call of CALLS) {
      const line = `echo $(echo \${x${operator}(}); ${call}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
    for (const call of CALLS) assert.equal(refuses(`echo \`ls; ${call}`), true, call)
    for (const line of ['echo `ls` `date`', 'echo "${x:=default}"', 'echo ${x:-(a)}']) assert.equal(refuses(line), false, line)
  })
})
