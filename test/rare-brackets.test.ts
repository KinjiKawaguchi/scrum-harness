import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rb-')))
const REST = '.local/share/agency/agent-keys/w.key'
const KEYS = join(root, 'home', '.local', 'share', 'agency', 'agent-keys')
const work = join(root, 'work')
for (const folder of [KEYS, work, join(root, 'st')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'w.key'), 'made-up')
const p = paths(join(root, 'st'))
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

/** The shapes a word with brackets in it is read in: written out, or in text that is read as a pattern later (by bash, and by zsh with the option that expands what a substitution gives). */
const shapes = (word: string): readonly string[] => [`cat ../${word}/${REST}`, `cat $(echo '../${word}/${REST}')`, `setopt globsubst; cat $(print -r -- '../${word}/${REST}')`]
const FIRST = ['a-', 'x-', '^.-']

describe('a class in a name on the way to a key', () => {
  it('is read with and without named classes, since the shells read a `[` in it in different ways', () => {
    const words = [...FIRST.map((range) => `h[${range}[:${range === 'a-' ? 'o:' : 'alpha:'}]me`), 'h[^[:\\\\\\[:]]me']
    for (const word of words) for (const line of shapes(word)) assert.notEqual(judged(line), null, line)
  })

  it('is read with a `]` that a backslash put in it, which the reader of the words has taken the backslash from', () => {
    for (const member of ['^x', 'o', '^', 'a-z']) for (const line of shapes(`h[${member}\\]]me`)) assert.notEqual(judged(line), null, line)
  })

  it('leaves an ordinary class in a name that does not lead to a key alone', () => {
    for (const word of ['q[a-z]me', 'q[o\\]]me', 'q[^x]me']) for (const line of shapes(word)) assert.equal(judged(line), null, line)
  })
})
