import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { cutWhereAlike, foldersToldApart } from '../src/hooks/option-folders.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const box = realpathSync(mkdtempSync(join(tmpdir(), 'option-folders-')))
after(() => rmSync(box, { recursive: true, force: true }))
const TOP = join(box, 'top')
const HARNESS = join(TOP, 'scrum')
const WORK = join(box, 'work')
for (const folder of [HARNESS, join(WORK, 'src')]) mkdirSync(folder, { recursive: true })
symlinkSync(TOP, join(WORK, 'link'))
symlinkSync(join(TOP, 'later'), join(WORK, 'dangling'))

const inWork = (names: readonly string[]): readonly string[] => names.map((name) => join(WORK, name))
const kept = (names: readonly string[], words: readonly string[], guarded: readonly string[] = [HARNESS]): readonly string[] => foldersToldApart(inWork(names), words, guarded).map((folder) => folder.slice(WORK.length + 1))
const judged = (command: string, harness = HARNESS): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(harness), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(TOP, 'agent-keys'), join(TOP, 'later/keys')], launchers: [] }, refusesUnknownTargets: true, project: { root: WORK, files: [join(WORK, '.claude/settings.json')] } })
const settings = (count: number): string => Array.from({ length: count }, (_, at) => `-DNAME_${at}=value${at}`).join(' ')

describe('the folders that the options of a command give', () => {
  it('are one where they are not there and no word leads out of them', () => assert.deepEqual(kept(['a', 'b', 'c/d', 'e/f/g'], ['out.txt']), ['a']))

  it('are one for each depth that the words may climb', () => {
    assert.deepEqual(kept(['a', 'b', 'c/d', 'e/f', 'g/h/i', 'j/k/l/m'], ['../x']), ['a', 'c/d'])
    assert.deepEqual(kept(['a', 'b', 'c/d', 'e/f', 'g/h/i', 'j/k/l/m'], ['../x', 'y/../z']), ['a', 'c/d', 'g/h/i'])
    assert.deepEqual(kept(['a', 'c/d', 'g/h/i', 'j/k/l/m'], ['../../x']), ['a', 'c/d', 'g/h/i'])
  })

  it('are told apart by the folder that is there', () => assert.deepEqual(kept(['a', 'src/a', 'src/b'], ['x']), ['a', 'src/a']))

  it('are all kept where they are there, or where a link leads on', () => assert.deepEqual(kept(['a', 'src', 'link', 'dangling', 'link/scrum', 'b'], ['x']), ['a', 'src', 'link', 'dangling', 'link/scrum']))

  it('are all kept on the way to a guarded place, and in it', () => {
    const guarded = [join(WORK, 'new/keys')]
    assert.deepEqual(kept(['a', 'new', 'new/keys', 'new/keys/x', 'new/other', 'b'], ['x'], guarded), ['a', 'new', 'new/keys', 'new/keys/x', 'new/other'])
    // The guarded place is not there yet, and a link leads to the folder it will be in.
    assert.deepEqual(kept(['a', 'link/agent-keys', 'link/agent-keys/x'], ['x'], [join(TOP, 'agent-keys')]), ['a', 'link/agent-keys', 'link/agent-keys/x'])
  })

  it('are kept where the disk cannot tell', () => assert.deepEqual(kept(['a', 'x'.repeat(300), 'b'], ['x']), ['a', 'x'.repeat(300)]))

  it('are all kept where a word may be more than it says', () => {
    for (const word of ['*', '?', '[a]', '{a,b}', '(a)', '^a', 'a#', 'file:%2E%2E/x', '%2e%2e/x']) assert.deepEqual(kept(['a', 'b'], [word]), ['a', 'b'], word)
  })
})

describe('a folder that options one after another lead to is cut where more names would not tell it apart', () => {
  const cut = (name: string, given: readonly string[], words: readonly string[], guarded: readonly string[] = [HARNESS]): string => cutWhereAlike(given, words, guarded)(join(WORK, name)).slice(WORK.length + 1)

  it('keeps as many names below the folder that is there as the words and the options can climb, and one more', () => {
    assert.equal(cut('a/b/c', [], ['x']), 'a')
    assert.equal(cut('a/b/c', [], ['../x']), 'a/b')
    assert.equal(cut('a/b/c/d', ['../..'], ['x']), 'a/b/c')
    assert.equal(cut('a/b/c/d/e', ['..'], ['../x', '../y']), 'a/b/c/d')
    assert.equal(cut('src/a/b', [], ['x']), 'src/a')
    assert.equal(cut('src', [], ['x']), 'src')
  })

  it('cuts nothing on the way to a guarded place, where a word may be more than it says, or where the disk cannot tell', () => {
    assert.equal(cut('new/keys/x', [], ['x'], [join(WORK, 'new/keys')]), 'new/keys/x')
    assert.equal(cut('a/b/c', [], ['*']), 'a/b/c')
    assert.equal(cut('a/b/c', ['{d,e}'], ['x']), 'a/b/c')
    assert.equal(cut(`${'x'.repeat(300)}/b`, [], ['y']), `${'x'.repeat(300)}/b`)
  })

  it('leaves what a later option climbs to, also where only a variable of the line says how far', () => {
    const name = ['config', 'json'].join('.')
    assert.notEqual(judged(`U=../../../..; env -C a -C b -C c -C d -C $U rm ../top/scrum/${name}`), null)
    assert.equal(judged(`U=../../../..; env -C a -C b -C c -C d -C $U rm ${name}`), null)
  })
})

describe('a command with many options that may give a folder', () => {
  // Judged in the folder of each option, these are more judgements than are made of one line.
  it('is judged in a few folders, and passes', () => { for (const tool of ['python3 -m cmake', 'cmake']) assert.equal(judged(`${tool} -S . -B build -G Ninja ${settings(100)}`), null, tool) })

  it('is refused where one of them leads to a file of the harness', () => {
    const name = ['config', 'json'].join('.')
    for (const line of [`python3 -m cmake ${settings(40)} -D${HARNESS} -B ${name}`, `env -C a -C b -C link/scrum rm ${name}`, `env -C a -C link rm scrum/${name}`, `env -C a -C b/c rm ../../../top/scrum/${name}`, `env -C a -C b/c rm ../../link/scrum/${name}`, `cmake ${settings(100)} && rm link/scrum/${name}`, `env -C a -C b/c cat x > ../../link/scrum/${name}`, `env -C a -C b/c cat < ../../link/agent-keys/k`]) assert.notEqual(judged(line), null, line)
    // Guarded places that are not there yet.
    for (const line of [`env -C ${TOP}/a -C ${TOP}/later cat keys/k`, 'env -C a -C .claude rm settings.json']) assert.notEqual(judged(line), null, line)
    assert.notEqual(judged(`env -C ${TOP}/a -C ${TOP}/new/state rm ${name}`, join(TOP, 'new/state')), null)
    for (const line of [`env -C ${TOP}/a -C ${TOP}/b cat keys/k`, 'env -C a -C b rm settings.json']) assert.equal(judged(line), null, line)
  })
})
