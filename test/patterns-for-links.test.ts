import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { MOST_ENTRIES_READ, MOST_FOLDERS_MATCHED, MOST_LINKS_READ } from '../src/hooks/pattern-folders.ts'
import { throughLinks } from '../src/hooks/link-patterns.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'pl-')))
const NAMES = ['.local', 'share', 'agency', 'agent-keys']
const KEYS = join(root, 'home', ...NAMES)
const STATE = join(root, 'home', '.claude', 'scrum')
const work = join(root, 'work')
const many = join(root, 'many')
const wide = join(root, 'wide')
for (const folder of [KEYS, join(STATE, 'talk', 'inbox'), join(work, 'src'), many, wide]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
symlinkSync(join(root, 'home'), join(work, 'lk'))
symlinkSync(STATE, join(work, 'st'))
symlinkSync(join(root, 'work', 'src'), join(work, 'ls'))
for (let at = 0; at <= MOST_LINKS_READ; at += 1) symlinkSync(join(root, 'work', 'src'), join(many, `m${at}`))
for (let at = 0; at <= MOST_FOLDERS_MATCHED; at += 1) mkdirSync(join(wide, `d${at}`))
const big = join(root, 'big')
mkdirSync(big)
for (let at = 0; at <= MOST_ENTRIES_READ; at += 1) writeFileSync(join(big, `e${at}`), '')
const hundred = join(root, 'hundred')
mkdirSync(hundred)
for (let at = 0; at < MOST_FOLDERS_MATCHED + 40; at += 1) symlinkSync(join(root, 'work', 'src'), join(hundred, `k${at}`))
const manyFolders = join(root, 'many-folders')
mkdirSync(manyFolders)
for (let at = 0; at <= MOST_LINKS_READ; at += 1) mkdirSync(join(manyFolders, `d${at}`))
const plain = join(root, 'plain')
mkdirSync(plain)
for (let at = 0; at <= MOST_LINKS_READ + 10; at += 1) writeFileSync(join(plain, `p${at}.ts`), '')
const deep = join(root, 'deep', ...Array.from({ length: 8 }, () => 'a'))
mkdirSync(deep, { recursive: true })
const p = paths(STATE)
const judged = (command: string, cwd: string = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
const READERS = ['cat', 'head -c 3', 'grep made', 'cp -t /dev/null']
const LINKS = ['l*', 'l?', '[l]*', 'l[km]', '?k', '*k', 'l*k', '[!x]k']

describe('a pattern that matches a link', () => {
  it('is judged by where the link leads, for each link it matches', () => {
    for (const link of LINKS) {
      for (const reader of READERS) assert.notEqual(judged(`${reader} ${link}/${NAMES.join('/')}/one.key`), null, `${reader} ${link}`)
      for (const tail of [NAMES.slice(0, 2), NAMES.slice(0, 3), NAMES]) assert.notEqual(judged(`grep -r made ${link}/${tail.join('/')}`), null, `${link}/${tail.join('/')}`)
      assert.notEqual(judged(`grep -r made ${link}`), null, link)
    }
  })

  it('is judged through the links of the patterns that follow it, and for a store of the harness', () => {
    for (const link of ['l*', 'l?']) {
      assert.notEqual(judged(`cat ${link}/.l*/share/*/agent-keys/one.key`), null)
      assert.notEqual(judged(`cat ${link}/.local/s*/a*/agent-keys/one.key`), null)
    }
    for (const link of ['s*', 's?', '?t']) assert.notEqual(judged(`echo x > ${link}/talk/inbox/x`), null, link)
  })

  it('leaves a pattern that leads nowhere guarded alone', () => {
    for (const line of ['cat l*/src/a.ts', 'cat ls*/a.ts', 'cat ?s/x', 'cat src/*', 'cat *', 'cat l*/x/y/z', 'grep -r made src', 'grep -r made ls', 'grep -r made l?/src', 'echo x > l*/a.txt', 'cat s*/a.txt']) assert.equal(judged(line), null, line)
    for (const line of ['cat l*/.local/x', 'cat l*/share/other/one.key']) assert.equal(judged(line), null, line)
  })

  it('is refused where more would have to be looked at than the limits allow, and only where what follows it may lead to a key folder', () => {
    for (const reader of READERS) assert.notEqual(judged(`${reader} ../many/m*/${NAMES.join('/')}/one.key`, work), null, reader)
    assert.notEqual(judged('grep -r made m*', many), null)
    assert.equal(judged('cat m*/a.ts', many), null)
    for (const line of ['ls d*/*', 'du -sh d*/*', 'ls -d d*/*/', 'grep -rl foo d*/*', 'cat d*/*/x.ts', 'head -1 */*/Cargo.toml']) assert.equal(judged(line, wide), null, line)
    assert.equal(judged('cat d*/a.ts', wide), null)
    assert.equal(judged(`cat d*/${NAMES.join('/')}/one.key`, wide), null)
  })

  it('counts only the links a pattern matches, not the files or folders: a pattern that matches many plain files is an ordinary one', () => {
    for (const line of ['cat plain/*.ts', 'wc -l plain/*.ts', 'rm -f plain/*', 'node --test plain/*.ts', 'git add plain/p*', 'grep -r made p*', 'for f in plain/*.ts; do cat $f; done']) assert.equal(judged(line, root), null, line)
    assert.equal(judged('cat p*.ts', plain), null)
    // More links than folders may be matched, up to the number of links that is looked at.
    for (const line of ['cat k*', 'grep -r made k*', 'cat k*/a.ts']) assert.equal(judged(line, hundred), null, line)
  })

  it('makes the paths that the links lead to, and says so where it cannot', () => {
    const relevant = (): boolean => true
    assert.deepEqual(throughLinks(`${work}/lk*/${NAMES[0]}`, (path) => realpathSync(path), relevant), [join(root, 'home', NAMES[0] as string)])
    assert.deepEqual(throughLinks(`${work}/src/*`, (path) => realpathSync(path), relevant), [])
    assert.equal(throughLinks(`${many}/m*/x`, (path) => realpathSync(path), relevant), null)
    assert.equal(throughLinks(`${big}/e3276?/x`, (path) => realpathSync(path), relevant), null)
    assert.equal(throughLinks(`${manyFolders}/d*/x*/y`, (path) => realpathSync(path), relevant), null)
    assert.deepEqual(throughLinks(`${wide}/d*/x*/y`, (path) => realpathSync(path), relevant), [])
    assert.deepEqual(throughLinks(`${wide}/d*/x`, (path) => realpathSync(path), relevant), [])
    assert.equal(throughLinks(`${big}/e*/x`, (path) => realpathSync(path), relevant), null)
    assert.deepEqual(throughLinks(`${root}/deep/a*/a*/a*/a*/a*/x`, (path) => realpathSync(path), relevant), [])
    assert.equal(throughLinks(`${root}/deep/a*/a*/a*/a*/a*/a*/a*/x`, (path) => realpathSync(path), relevant), null)
    assert.equal(throughLinks(`${work}/{lk,st}/x`, (path) => realpathSync(path), relevant), null)
    assert.deepEqual(throughLinks(`${work}/l*/x`, (path) => realpathSync(path), () => false), [])
  })
})
