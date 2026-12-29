import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'r4-')))
const KEYS = join(root, 'home', '.local', 'share', 'agency', 'agent-keys')
const work = join(root, 'work')
for (const folder of [KEYS, work, join(root, 'far', 'deep', 'er')]) mkdirSync(folder, { recursive: true })
symlinkSync(join(root, 'far', 'deep', 'er'), join(work, 'fd'))
symlinkSync(join(root, 'home'), join(work, 'hm'))
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
const REST = '.local/share/agency/agent-keys/one.key'

describe('a pattern in quotes in front of `..`, which a shell reads later', () => {
  it('is refused however what follows spells the way to the key folder', () => {
    for (const word of [`f*/../../.././home/${REST}`, `f*/../../..//./home/${REST}`, `f*/../../../work/hm/${REST}`, `f*/../../../h[o]me/${REST}`]) {
      for (const line of [`set -- '${word}'; cat $1`, `for x in '${word} '; do cat $x; done`]) assert.notEqual(judged(line), null, line)
    }
  })

  it('is refused in other letters where the disk takes them for the same name', { skip: process.platform !== 'darwin' }, () => {
    assert.notEqual(judged(`set -- 'f*/../../../HOME/${REST}'; cat $1`), null)
  })

  it('is refused where nothing follows, so that the word is a folder above', () => {
    for (const word of ['f*/../../..', 'f*/../../../', 'f*/../../../.', 'f*/../../.././', 'f*/..', 'f*/../']) assert.notEqual(judged(`set -- '${word}'; grep -r made $1`), null, word)
  })

  it('is left alone in the code of sed and in a message', () => {
    for (const line of ["sed 's/[0-9]/../' a.txt", "sed 's/[0-9]/../g' a.txt", "sed -E '2s/x*/../' a.txt", "git commit -m 'docs: [a](x/../b.md)'"]) assert.equal(judged(line), null, line)
  })
})

describe('a bracket with a slash in it, in quotes', () => {
  const deep = join(work, 'a', 'b', 'c', 'd', 'e')
  const judgedDeep = (command: string): string | null =>
    selfGuardReason({ tool_name: 'Bash', cwd: deep, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })

  it('is the code of sed or grep, however deep the working folder is', () => {
    for (const line of ["sed 's/[^/]*\\///g' a.txt", "sed -E 's#[^/]*/##g' a.txt", "sed -E 's/[^/]+\\/\\.\\.\\///g' a.txt", "grep -o '[^/]*$' a.txt"]) assert.equal(judgedDeep(line), null, line)
  })

  it('does not hide a pattern that reaches a key', () => {
    mkdirSync(join(work, 'x[y'), { recursive: true })
    for (const line of [`cat $(echo 'x[y/../../h*/${REST}')`, `cat $(echo '../h*/${REST}')`, `cat ../h[^/]*/${REST}`]) assert.notEqual(judged(line), null, line)
  })
})

describe('an input spelled like a text of its command', () => {
  it('is read as the pattern it is', () => {
    const at = '../home/.loca[l ]/share/agency/agent-keys/one.key'
    assert.notEqual(judged(`cat - '${at}' < ${at.replace(' ', '\\ ')}`), null)
  })
})
