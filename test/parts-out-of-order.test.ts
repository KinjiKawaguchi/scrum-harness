import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const ABOVE = join(homedir(), 'made-up-folder')
const WORK = join(ABOVE, 'a', 'b')
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(join(ABOVE, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(ABOVE, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true })

/** Goes up one folder as it is written, and reads what is there: two folders up is the one that holds the keys. */
const upOnce = (part: string): string => `${part}; cat agent-keys/one.key`

describe('a line that moves between folders', () => {
  it('is judged in the order it is written where a loop, a function or a trap is only in a text', () => {
    const texts = ["git commit -m 'fix f() for x'", 'echo "while it runs, trap()"', "python3 -c 'print([x for x in range(3)])'", "python3 - <<'E'\ndef f():\n  for x in y:\n    pass\nE\n:", "grep -n 'select() or for' notes.md", "alias g='git status'"]
    for (const text of texts) assert.equal(judged(upOnce(`${text}; cd ..`)), null, text)
  })
  it('is judged in every folder a part leads to where a shell runs a loop, a function or a trap', () => {
    const parts = [
      'for i in 1 2; do cd ..; done', 'for((i=0;i<2;i++)); do cd ..; done', 'foreach i (1 2); cd ..; end', 'while x; do cd ..; done', 'while((n++<2)); do cd ..; done', 'until x; do cd ..; done', 'select i in 1 2; do cd ..; done', 'repeat 2; do cd ..; done',
      'f() { cd ..; }; f; f', 'function f { cd ..; }; f; f', 'trap "cd .." DEBUG; :; :', '{for i in 1 2; do cd ..; done}', '{while((n++<2)); do cd ..; done}', 'fo\\\nr i in 1 2; do cd ..; done', 'if x; then for i in 1 2; do cd ..; done; fi', "shopt -s expand_aliases; alias g='for i in 1 2; do cd ..; done'\ng",
    ]
    for (const part of parts) assert.notEqual(judged(upOnce(part)), null, part)
    for (const late of ['function g { cat agent-keys/one.key; }; cd ../..; g', 'g() { cat agent-keys/one.key; }; cd ../..; g', "trap 'cat agent-keys/one.key' EXIT; cd ../.."]) assert.notEqual(judged(late), null, late)
  })
  it('is judged so too where the loop is in a text that is handed to a shell', () => {
    for (const shell of ["bash -c 'P'", "eval 'P'", "env zsh -c 'P'", "find . -exec sh -c 'P' \\;"]) assert.notEqual(judged(shell.replace('P', upOnce('for i in 1 2; do cd ..; done'))), null, shell)
    assert.notEqual(judged(upOnce("eval 'for i in 1 2; do cd ..; done'")), null)
  })
})
