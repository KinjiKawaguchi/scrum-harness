import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'r3-')))
const home = join(root, 'home')
const KEYS = join(home, '.local', 'share', 'agency', 'agent-keys')
const work = join(root, 'work')
for (const folder of [KEYS, work, join(root, 'far', 'deep', 'er')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
symlinkSync(join(root, 'far', 'deep', 'er'), join(work, 'fd'))
/** The line as judged with the home folder of the box, which is put back after it. */
const judged = (command: string): string | null => {
  const before = process.env.HOME
  process.env.HOME = home
  try {
    return selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, paths(join(root, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
  } finally {
    process.env.HOME = before
  }
}
const allRefused = (lines: readonly string[]): void => { for (const line of lines) assert.notEqual(judged(line), null, line) }
const REST = '.local/share/agency/agent-keys'

describe('a line that sets the home folder or the working folder for something else', () => {
  it('is still judged by what they are where the key is named', () => {
    allRefused([`cat ~/${REST}/one.key`, `HOME=/tmp true; cat ~/${REST}/one.key`, `HOME=/tmp true; cat $HOME/${REST}/one.key`, `(HOME=/tmp); cat ~/${REST}/one.key`, `cat ~/${REST}/one.key; HOME=/tmp`, `HOME=/tmp true; grep -r made ~/.local`])
    allRefused([`(PWD=/tmp); cat "$PWD/../home/${REST}/one.key"`])
  })

  it('is judged so for the folder of an option too', () => {
    allRefused([`HOME=/tmp true; env -C ~/${REST} cat one.key`])
  })

  it('is allowed where it names nothing that is kept', () => {
    for (const line of ['HOME=/tmp true; cat ~/a.txt', '(HOME=/tmp); ls', 'PWD=/tmp true; cat $PWD/a.txt']) assert.equal(judged(line), null, line)
  })
})

describe('a space in a word', () => {
  it('does not hide a pattern in quotes that a shell reads later, which splits the word there', () => {
    allRefused([`set -- 'f*/../../../home/${REST}/one.key '; cat $1`, `for x in ' f*/../../../home/${REST}/one.key'; do cat $x; done`, `cat $(echo 'f*/../../../home/${REST}/one.key a')`])
  })

  it('does not make a text of an input, whose pattern the shell reads', () => {
    allRefused(['cat < ../home/.loca[l\\ ]/share/agency/agent-keys/one.key', 'cat < "../my dir/"../home/.l*/share/*/*/one.key'])
  })

  it('leaves a message and the code of sed or jq alone', () => {
    for (const line of ["git commit -m 'docs: [a](x/../b.md) and more'", "sed 's/[0-9]/../g' a.txt", `gh pr view 1 --json title -q '[.a // "", .b]'`]) assert.equal(judged(line), null, line)
  })
})
