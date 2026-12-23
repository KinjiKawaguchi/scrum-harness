import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ob-')))
const KEYS = join(root, 'home', '.local', 'share', 'agency', 'agent-keys')
const work = join(root, 'work')
const deep = join(work, 'a', 'b', 'c', 'd', 'e')
for (const folder of [KEYS, deep]) mkdirSync(folder, { recursive: true })
const judged = (command: string, cwd = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
const REST = '.local/share/agency/agent-keys/one.key'

describe('a bracket that is not closed in its part of a path, in quotes', () => {
  it('does not hide the pattern in front of it', () => {
    for (const word of [`../h*/${REST},[`, `../h*/${REST}[`, `../h*/${REST}#[^`]) assert.notEqual(judged(`cat $(echo '${word}' | tr -d ',')`), null, word)
  })

  it('stands for a letter over the slash in it, as zsh reads it', () => {
    for (const word of [`../h[^/]me/${REST}`, `../h[^/]*/${REST}`, `../h[o/]me/${REST}`, `../[/h]ome/${REST}`]) assert.notEqual(judged(`setopt globsubst; cat $(echo '${word}')`), null, word)
  })

  it('is left alone in a regular expression, however deep the working folder is', () => {
    const lines = ["sed 's/[^/]*\\///g' a.txt", "sed -E 's#[^/]*/##g' a.txt", "sed -E 's/[^/]+\\/\\.\\.\\///g' a.txt", "grep -o '[^/]*$' a.txt", "grep -oE 'https?://[^/]+/[^/]+/[^/]+' a.txt", "grep -rnE '^/[^/]+/' src", "rg -o 'src/[^/]+/[^/]+\\.ts' src", "grep -E '[^/]*/[^/]*/[^/]*/[^/]*/[^/]*/[^/]*' a.txt"]
    for (const cwd of [work, deep, root, join(root, 'home')]) for (const line of lines) assert.equal(judged(line, cwd), null, `${cwd}: ${line}`)
  })
})
