import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const STORE = mkdtempSync(join(tmpdir(), 'scrum-sed-written-'))
/** The configuration file of the made-up store. */
const SETTINGS = join(STORE, 'config.json')
const p = paths(STORE)
const reasonOf = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p)

const passes = (commands: readonly string[]): void => {
  for (const command of commands) assert.equal(reasonOf(command), null, command)
}
const refused = (commands: readonly string[]): void => {
  for (const command of commands) assert.notEqual(reasonOf(command), null, command)
}

/** An expression that only replaces, with the letter `w` in a name and a group behind it. */
const REPLACES = String.raw`'s#view/([^/]+/[^/]+).*#\1#'`

describe('a script of sed that holds no command that writes names no file to write', () => {
  it('passes a quoted expression with the letter in it, alone, in a pipe, and in place', () => {
    passes([`sed -E ${REPLACES} notes.txt`, `cat notes.txt | sed -E ${REPLACES} | sort`, `sed -i -E ${REPLACES} notes.txt`])
  })

  it('searches an expression that names a class in brackets', () => {
    refused(['[[:alpha:]]', '[[.a.]]', '[[=a=]]'].map((named) => `sed -E 's#view/(${named}+/[^/]+).*#\\1#' notes.txt`))
    passes([`sed -i -E 's#[[:space:]]+$##' notes.txt`])
  })

  it('refuses a command that writes, in place or not', () => {
    const file = SETTINGS
    const writes = [`'s/[a]/b/w ${file}'`, `'s/[a]/b/gw ${file}'`, `'w ${file}'`, `'/[x]/w ${file}'`, `'1,/[x]/w ${file}'`, `'s/[a]/b/;w ${file}'`]
    refused(writes.flatMap((script) => [`sed -n ${script} notes.txt`, `sed -i ${script} notes.txt`]))
  })

  it('refuses where only one of the two readings of the brackets makes the letter a command', () => {
    const file = SETTINGS
    const scripts = [`'s/[/]/a/w ${file}'`, `'/[/a]/w ${file}'`, `'s|[|]|a|w ${file}'`, `'s/[]/]/a/w ${file}'`, `'s/[^/]/a/w ${file}'`]
    refused(scripts.flatMap((script) => [`sed -n ${script} notes.txt`, `sed -i ${script} notes.txt`]))
  })

  it('judges every other word, and a script that is not surely the expression', () => {
    refused([
      `sed -e ${REPLACES} notes.txt`,
      `gsed -E ${REPLACES} notes.txt`,
      `sed() { true; }; sed -E ${REPLACES} notes.txt`,
      `sed -E "s#view/([^/]+/$x).*#\\1#" notes.txt`,
      `sed -i -E ${REPLACES} ${SETTINGS}`,
    ])
  })
})
