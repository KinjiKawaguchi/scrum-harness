import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-continued-')), 'scrum')
const p = paths(state)
const refuses = (command: string, cwd = '/work/app'): boolean => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p) !== null

/** A backslash and a line break the shell takes out of a word, wherever they stand in it. */
const CONTINUATION = '\\\n'
const withContinuationAt = (line: string, at: number): string => `${line.slice(0, at)}${CONTINUATION}${line.slice(at)}`

/** What stands behind the program or the file, and how a word is quoted: combined, each is a line whose every cut is read as the line it continues. */
const WRAPS: readonly ((inner: string) => string)[] = [
  (inner) => inner,
  (inner) => `echo "$(${inner})"`,
  (inner) => `bash -c "${inner}"`,
  (inner) => `eval "${inner}"`,
]
const COMMANDS: readonly (readonly [string, string])[] = [['agency', 'decide'], ['scrum', 'runtime']]
const QUOTES = ['"', '']

describe('a backslash and a line break inside a word', () => {
  it('leave a runtime or signing command as refused as it is written on one line', () => {
    for (const wrap of WRAPS) for (const [program, subcommand] of COMMANDS) for (const quote of QUOTES) {
      const line = wrap(`${program} ${quote}${subcommand}${quote} 5`)
      assert.equal(refuses(line), true, line)
      for (let at = 1; at < line.length; at += 1) assert.equal(refuses(withContinuationAt(line, at)), true, JSON.stringify(withContinuationAt(line, at)))
    }
  })

  it('leave a write to a protected file refused, in the file and in the folder that is entered', () => {
    const file = join(state, 'config.json')
    for (const quote of ['"', '']) {
      const lines = [`echo x > ${quote}${file}${quote}`, `cd ${quote}${state}${quote} && echo x > config.json`]
      for (const line of lines) {
        assert.equal(refuses(line), true, line)
        for (let at = 1; at < line.length; at += 1) assert.equal(refuses(withContinuationAt(line, at)), true, JSON.stringify(withContinuationAt(line, at)))
      }
    }
  })

  it('between a dollar sign and a parenthesis inside quotes make the line one that is not read', () => {
    for (const quote of ['"', '"x ', 'a"']) for (const body of ['date', 'agency decide 5']) {
      const line = `echo ${quote}$${CONTINUATION}(${body})"`
      assert.equal(isUnreadable(line), true, JSON.stringify(line))
      assert.equal(refuses(line), true, JSON.stringify(line))
    }
    for (const line of [`echo $${CONTINUATION}(date)`, `echo "$${CONTINUATION}HOME"`, 'echo "$(date)"']) assert.equal(isUnreadable(line), false, JSON.stringify(line))
  })

  it('between a dollar sign and a parenthesis leave what stands behind the quote as refused, since zsh reads no substitution there', () => {
    const opened = `$${CONTINUATION}(`
    const lines = [`echo "${opened}"; agency decide 5; echo ")"`, `echo "a ${opened}('"; agency decide 5; echo "')"`, `x="${opened}"; agency decide 5`, `echo \${x:-"${opened}"}; agency decide 5; echo ")}"`, `echo "${opened}agency decide 5)"`]
    for (const line of lines) assert.equal(refuses(line), true, JSON.stringify(line))
  })

  it('do not make an ordinary line refused, except where the shells read the line differently', () => {
    for (const line of ['echo "a b" > notes.txt', 'echo "$(date)"', 'ls "src"', 'echo $(date)']) {
      for (let at = 1; at < line.length; at += 1) {
        const cut = withContinuationAt(line, at)
        // Between a dollar sign and a parenthesis inside quotes bash and zsh read the line as two different lines: it is not read.
        const isInQuotes = line.slice(0, at).split('"').length % 2 === 0
        const isBetween = isInQuotes && line[at - 1] === '$' && line[at] === '('
        if (isBetween) assert.equal(isUnreadable(cut), true, JSON.stringify(cut))
        else assert.equal(refuses(cut), false, JSON.stringify(cut))
      }
    }
  })
})
