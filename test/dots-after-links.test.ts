import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolved } from '../src/hooks/folder-paths.ts'
import { keysReason } from '../src/hooks/key-guard.ts'
import type { SimpleCommand } from '../src/hooks/shell-words.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dl-')))
const KEYS = join(root, 'home', 'keys')
const STATE = join(root, 'home', 'state')
const work = join(root, 'work')
for (const folder of [KEYS, STATE, work, join(root, 'far', 'deep', 'er')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
writeFileSync(join(STATE, 'config.json'), '{}')
/** A link to a folder three levels down: three `..` behind it lead to `root`, and as text to the folder above the working folder. */
symlinkSync(join(root, 'far', 'deep', 'er'), join(work, 'fd'))
const p = paths(STATE)
const scope = { dirs: [KEYS], launchers: [] }
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: scope, refusesUnknownTargets: false })
const toolJudged = (tool: string, file: string): string | null =>
  selfGuardReason({ tool_name: tool, cwd: work, tool_input: { file_path: file } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: scope, refusesUnknownTargets: false })
/** The path from the link to the folder, as the disk reads it, to a file of the folder `home`. */
const up = (rest: string): string => `fd/../../../home/${rest}`

describe('a path with `..` behind a link to a folder', () => {
  it('is the file the disk takes it to be', () => {
    assert.equal(resolved(work, 'fd/../x'), join(root, 'far', 'deep', 'x'))
    assert.equal(resolved(work, up('keys/one.key')), join(KEYS, 'one.key'))
    assert.equal(resolved('/', `${work}/fd/../../../home`), join(root, 'home'))
    assert.equal(resolved(work, 'a/../b/./c//d'), join(work, 'b', 'c', 'd'))
    assert.equal(resolved(work, '../'.repeat(40)), '/')
    assert.equal(resolved(work, 'nothing/../x'), join(work, 'x'))
  })

  it('reaches a key that is kept, whatever reads it', () => {
    const key = up('keys/one.key')
    for (const line of [`cat ${key}`, `cat < ${key}`, `head -c 3 ${key}`, `cat fd/../../../home/keys/*`, `grep -r made fd/../../../home`, `cd fd; cat ../../../home/keys/one.key`, `cat ${work}/${key}`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const tool of ['Read', 'Edit']) assert.notEqual(toolJudged(tool, `${work}/${key}`), null, tool)
  })

  it('reaches the configuration, whatever writes it', () => {
    const file = up('state/config.json')
    for (const line of [`echo x > ${file}`, `echo x >> ${file}`, `tee ${file} < /dev/null`, `cp /dev/null ${file}`, `cd fd; echo x > ../../../home/state/config.json`, `echo x > ${work}/${file}`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const tool of ['Write', 'Edit']) assert.notEqual(toolJudged(tool, `${work}/${file}`), null, tool)
  })

  it('reaches a file after a cd that follows the disk (-P, set -P), where the folder is not the one the text names', () => {
    const state = 'home/state/config.json'
    for (const line of [
      'cd -P fd; cd ..; cat ../../home/keys/one.key', 'set -P; cd fd; cd ..; cat ../../home/keys/one.key', 'cd -P fd; cd ../..; cat ../home/keys/one.key', 'cd -P fd/../../../home/keys; cat one.key', 'cd fd; cd ..; cat ../home/keys/one.key',
      `cd -P fd; cd ..; echo x > ../../${state}`, `set -P; cd fd; cd ..; echo x > ../../${state}`, `cd -P fd; cd ../..; echo x > ../${state}`, `pushd -P fd; cd ..; echo x > ../../${state}`,
    ]) assert.notEqual(judged(line), null, line)
    for (const line of ['cd -P fd; cd ..; cat ../../home/other/a.txt', 'cd -P fd; cat ../x', 'set -P; cd fd; cd ..; ls']) assert.equal(judged(line), null, line)
  })

  it('does not follow a word whose folders in front of `..` are a pattern or braces, and refuses it', () => {
    for (const front of ['f*', './?d', '{fd,x}', 'f[a-z]', '*']) {
      for (const line of [`cat ${front}/../../../home/keys/one.key`, `echo x > ${front}/../../../home/state/config.json`, `tee ${front}/../../../home/state/config.json < /dev/null`, `cp /dev/null ${front}/../../../home/state/config.json`]) {
        assert.notEqual(judged(line), null, line)
      }
    }
    for (const line of ['cat f*/x', 'ls ./*/sub', 'echo {a,b}', 'cat ../*.txt', 'cat a/../*']) assert.equal(judged(line), null, line)
  })

  it('refuses such a word that writes, also where the keys are not kept', () => {
    const noKeys = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false })
    for (const front of ['f*', './?d', '{fd,x}', '*']) for (const line of [`echo x > ${front}/../../../home/state/config.json`, `tee ${front}/../../../home/state/config.json < /dev/null`, `cp /dev/null ${front}/../../../home/state/config.json`]) {
      assert.notEqual(noKeys(line), null, line)
    }
  })

  it('reaches a file that only the reading as text names, as the file tools and some programs read it', () => {
    // By the text `fd/../../home` is the guarded folder; by the disk it is a folder under `far`.
    const key = 'fd/../../home/keys/one.key'
    const file = 'fd/../../home/state/config.json'
    for (const tool of ['Read', 'Grep', 'Glob', 'Write', 'Edit']) assert.notEqual(selfGuardReason({ tool_name: tool, cwd: work, tool_input: { [tool === 'Grep' || tool === 'Glob' ? 'path' : 'file_path']: `${work}/${key}` } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: scope }), null, tool)
    for (const tool of ['Write', 'Edit']) assert.notEqual(toolJudged(tool, `${work}/${file}`), null, tool)
    for (const line of [`git grep --no-index -h made -- ${key}`, `grep -r made fd/../../home`, `cat ${work}/${key}`, `cp /dev/null ${file}`, `echo x > ${work}/${file}`]) assert.notEqual(judged(line), null, line)
  })

  it('reaches the folder that an unpacking is put in', () => {
    assert.notEqual(judged(`tar -x -C ${up('state')} -f a.tar`), null)
    assert.equal(judged(`tar -x -C ${up('other')} -f a.tar`), null)
  })

  it('reaches a file that is not there yet in a folder that is', () => {
    assert.notEqual(judged(`cat ${up('keys/folder/../other.key')}`), null)
    assert.notEqual(judged(`cat ${up('keys/other.key')}`), null)
  })

  it('does not stop a file that the disk takes it to be a file of no concern', () => {
    for (const line of [`cat ${up('other/a.txt')}`, `echo x > ${up('other/a.txt')}`, 'cat fd/../x', 'cd fd; cat ../x', 'echo x > fd/../../note.txt', 'ls fd/..', 'cat ./a/../b.txt']) {
      assert.equal(judged(line), null, line)
    }
  })

  it('is read as the plain path where there is no link', () => {
    for (const line of [`cat ${join(work, '..', 'home', 'keys', 'one.key')}`, `echo x > ../home/state/config.json`, 'cat ../home/keys/one.key']) {
      assert.notEqual(judged(line), null, line)
    }
  })
})

describe('the guard of the keys, on its own', () => {
  /** Tools that do not look at the disk: only the path of the word decides. */
  const tools = { expand: (word: string) => word, canonical: (path: string) => path, subcommand: (rest: readonly string[]) => rest[0] ?? '' }
  const keysIn = (words: readonly string[]): string | null => keysReason({ words, redirects: [] } as unknown as SimpleCommand, words, scope, work, tools)

  it('reaches a key by a relative path or by an absolute one, with `..` behind a link to a folder', () => {
    assert.notEqual(keysIn(['cat', up('keys/one.key')]), null)
    assert.notEqual(keysIn(['cat', `${work}/${up('keys/one.key')}`]), null)
    assert.notEqual(keysIn(['grep', '-r', 'made', `${work}/fd/../../../home`]), null)
    assert.equal(keysIn(['cat', up('other/a.txt')]), null)
  })
})
