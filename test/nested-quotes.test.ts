import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-nested-')), 'scrum')
const p = paths(state)
const refuses = (command: string): boolean => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p) !== null
const CONTINUATION = '\\\n'

/** The signing call that follows the quoted part on the same line. */
const CALLS = ['agency decide 5', `echo x > ${join(state, ['config', 'json'].join('.'))}`]
const OPENERS = ['${x:-', '${x:+', '${x-', '${x%', '${x:=']

describe('a quoted part with a parameter that has quotes of its own', () => {
  it('ends where the shell ends it, so what follows the parameter is read as a command', () => {
    for (const opener of OPENERS) for (const quote of ['"', "'"]) for (const filler of [' # ', ' x ', ' ; ']) for (const call of CALLS) {
      const line = `echo "${opener}${quote}${filler}${quote}}"; ${call}`
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is read to the brace that closes it, also where it holds a quoted part and a nested parameter', () => {
    for (const call of CALLS) {
      for (const line of [`echo "\${x:-"a b"}" ; ${call}`, `echo "\${x:-"\${y:-"z"}"}"; ${call}`, `echo "a \${x:-"b"} c"; ${call}`]) assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('is not read where the shells part over a dollar sign, a continued line and a bracket', () => {
    for (const bracket of ['(', '{']) for (const lead of [`$${CONTINUATION}`, '$$', `$$${CONTINUATION}`]) {
      const line = `echo "${lead}${bracket}x"`
      assert.equal(isUnreadable(line), true, JSON.stringify(line))
    }
  })

  it('leaves an ordinary parameter between quotes alone', () => {
    for (const line of ['echo "${HOME}/a"', 'echo "${x:-default}"', 'echo "${x:-"a b"}"', "echo \"${x:-'a'}\"", 'echo "a ${x} b ${y:-z}"', 'echo "$HOME" "$x"', 'echo "$$"']) assert.equal(refuses(line), false, line)
  })
})
