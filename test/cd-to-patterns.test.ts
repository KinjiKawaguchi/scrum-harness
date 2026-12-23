import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { foldersMatching, MOST_ENTRIES_READ, MOST_FOLDERS_MATCHED, MOST_LINKS_READ } from '../src/hooks/pattern-folders.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'cp-')))
const work = join(root, 'work')
const KEYS = join(root, 'home', '.local', 'share', 'agency', 'agent-keys')
const STATE = join(root, 'home', '.claude', 'scrum')
for (const folder of [KEYS, join(STATE, 'talk', 'inbox'), join(root, 'work', 'src'), join(root, 'hx'), join(root, 'ha'), join(root, 'wide')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
writeFileSync(join(root, 'hf'), 'a file')
symlinkSync(join(root, 'home'), join(root, 'wk'))
for (let at = 0; at <= MOST_FOLDERS_MATCHED; at += 1) mkdirSync(join(root, 'wide', `d${at}`))
mkdirSync(join(root, 'big'))
for (let at = 0; at <= MOST_ENTRIES_READ; at += 1) writeFileSync(join(root, 'big', `e${at}`), '')
mkdirSync(join(root, 'files'))
for (let at = 0; at <= MOST_LINKS_READ; at += 1) symlinkSync(join(root, 'hf'), join(root, 'files', `f${at}`))
symlinkSync(join(root, 'hf'), join(work, 'lfile'))
const p = paths(STATE)
const judged = (command: string, cwd: string = root): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
const MOVES = ['cd', 'pushd', 'builtin cd', 'command cd']
const READS = ['grep -r made', 'rg made', 'fd made', 'find -name x']

const inWork = (command: string): string | null => judged(command, work)

describe('a cd to a pattern', () => {
  it('goes where the disk says: the only folder the pattern matches', () => {
    for (const move of MOVES.slice(0, 2)) for (const folder of ['../ho*', '../h?me', '../ho[lm]e', '../ho*/']) for (const read of READS) assert.notEqual(inWork(`${move} ${folder}; ${read}`), null, `${move} ${folder} ${read}`)
    for (const folder of ['../wor*', '../w?rk', 's*', '../work/s*']) for (const read of READS) assert.equal(inWork(`cd ${folder}; ${read}`), null, `${folder} ${read}`)
  })

  it('may go to each folder the pattern matches, where it matches more than one', () => {
    for (const folder of ['../h*', '../h?*', '../[hw]*']) for (const read of READS) assert.notEqual(inWork(`cd ${folder}; ${read}`), null, `${folder} ${read}`)
  })

  it('knows the folder after the pattern, where it stays or goes to one folder, and does not where it may be any of several', () => {
    const KEY_PATH = '.local/share/agency/agent-keys/one.key'
    for (const line of ['cd zz*', 'cd ../hf*', 'cd lfile*', 'cd ../w*/nothing', 'cd ../wor*', 'cd ../w?rk', 'cd ../wor*/']) assert.equal(inWork(`${line}; cat ${KEY_PATH}`), null, line)
    for (const line of ['cd ../h*', 'cd ../h?*', 'cd {zz,x}']) assert.notEqual(inWork(`${line}; cat ${KEY_PATH}`), null, line)
    // A link to a file is no folder to go to: the shell stays where it is, and `..` is the folder above it.
    assert.notEqual(inWork(`cd lfile*; cat ../home/${KEY_PATH}`), null)
  })

  it('stays where it is where the pattern matches no folder, or only a file', () => {
    for (const folder of ['zz*', '../hf*', 'nothing/*']) for (const read of READS) assert.equal(inWork(`cd ${folder}; ${read}`), null, `${folder} ${read}`)
  })

  it('is not told where the pattern matches more than is looked at, or is one that is not read', () => {
    assert.equal(foldersMatching(join(root, 'wide'), 'd*'), null)
    assert.equal(foldersMatching(join(root, 'big'), 'e*'), null)
    assert.equal(foldersMatching(join(root, 'files'), 'f*'), null)
    assert.equal(foldersMatching(root, '{home,work}'), null)
    assert.equal(foldersMatching(root, 'ho(me|x)'), null)
    assert.deepEqual(foldersMatching(root, 'ho*'), [join(root, 'home')])
    assert.deepEqual(foldersMatching(root, 'w*/..'), [root])
    assert.deepEqual(foldersMatching(root, `${root}/work/s*`), [join(root, 'work', 'src')])
  })

  it('goes through a link that a pattern matches', () => {
    for (const read of READS) assert.notEqual(inWork(`cd ../wk*; ${read}`), null, read)
  })
})
