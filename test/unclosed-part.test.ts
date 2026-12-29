import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const p = paths('/zz-unclosed-part/st')
const refuses = (command: string): boolean => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p) !== null

/** What opens a part of a word that a brace or a bracket is to close, with a parenthesis in it that nothing closes. */
const OPENERS = ['${x:-(', '${x:=(', '${x:+(', '${x#(', '${x%(', '${x/(', 'a${x:-(', '"${x:-(']
/** What follows: a call that the guard refuses, on the line, behind a separator or a line break. */
const CALLS = ['agency decide 5', 'scrum runtime serve']
const SEPARATORS = [' ; ', ' && ', ' || ', '\n', ' | ']

describe('a part of a word that nothing closes', () => {
  it('is not read, since the shells do not agree where they give it up', () => {
    for (const opener of OPENERS) for (const separator of SEPARATORS) for (const call of CALLS) {
      for (const line of [`echo ${opener}${separator}${call}`, `echo ${opener}x)${separator}${call}`]) assert.equal(refuses(line), true, JSON.stringify(line))
    }
  })

  it('leaves a part that is closed, and an ordinary line, as they were', () => {
    for (const line of ['echo ${x:-a}', 'echo ${x:-(a)}', 'echo "${x:-(a)}" ; ls', 'echo ${x} ; ls -l', 'echo $((1 + 2)) ; ls']) assert.equal(refuses(line), false, JSON.stringify(line))
  })
})
