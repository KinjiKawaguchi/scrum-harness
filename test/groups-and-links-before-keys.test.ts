import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The key folder and the state folder have no folder in common but the root, so that each line is judged by the guard of the keys or by that of the store, not by both. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'r2-')))
const KEYS = join(root, 'home', 'keys')
const STATE = join(root, 'st')
const work = join(root, 'work')
for (const folder of [KEYS, STATE, work, join(root, 'far', 'deep', 'er')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
writeFileSync(join(STATE, 'config.json'), '{}')
symlinkSync(join(root, 'far', 'deep', 'er'), join(work, 'fd'))
symlinkSync(join(root, 'home'), join(work, 'lk'))
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, paths(STATE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
const allRefused = (lines: readonly string[]): void => { for (const line of lines) assert.notEqual(judged(line), null, line) }

describe('a group in parentheses on the way to a guarded file', () => {
  it('is refused in front of a `..` where the word is an input or the place of a redirect', () => {
    allRefused(['cat < (fd|x)/../../../home/keys/one.key', 'cat < @(fd|x)/../../../home/keys/one.key'])
    allRefused(['echo x > (fd)/../../../st/config.json', 'echo x > @(fd|x)/../../../st/config.json'])
  })

  it('is refused where the group itself holds the `..`', () => {
    allRefused(['cat fd/(..|x)/(..|x)/(..|x)/home/keys/one.key'])
  })

  it('is refused where the group stands for the key folder or one above it', () => {
    allRefused([`cat ${root}/home/(keys|zz)/one.key`, `cat ${root}/home/@(keys|zz)/one.key`, `cat ${root}/(home|zz)/keys/one.key`])
    assert.equal(judged(`cat ${work}/(a|b)/x.txt`), null)
  })
})

describe('the folders in front of a pattern, and what holds the key folder', () => {
  it('are read by the disk and by the text in a path from `/` with a `..` behind a link', () => {
    allRefused([`cat ${work}/fd/../../../home/ke*/one.key`, `cat ${work}/fd/../../home/ke*/one.key`, `cat ${work}/../home/ke*/one.key`])
  })

  it('is refused to be moved, linked, or copied through a link or to a folder that an option gives', () => {
    allRefused([`mv ${root}/home q`, `ln -s ${root}/home q`, 'cp -r lk out', `cp -r -t out ${root}/home`, `cp -r --target-directory=out ${root}/home`])
    for (const line of ['mv a.txt q', 'ln -s a.txt q', 'cp -r a out', 'cp -t out a.txt']) assert.equal(judged(line), null, line)
  })
})
