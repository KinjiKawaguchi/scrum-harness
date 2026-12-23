import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { mayLeadTo } from '../src/hooks/name-chain.ts'
import { foldersSearched } from '../src/hooks/search-operands.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'uf-')))
const NAMES = ['.local', 'share', 'agency', 'agent-keys']
const KEYS = join(root, 'home', ...NAMES)
const STATE = join(root, 'home', '.claude', 'scrum')
const work = join(root, 'work')
for (const folder of [KEYS, join(STATE, 'talk', 'inbox'), work, join(root, 'home', 'app')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
const p = paths(STATE)
const judged = (command: string, cwd: string = work): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })
const home = join(root, 'home')
const SEARCHES = ['grep -r made', 'grep -rn made', 'grep -R made', 'grep --recursive made', 'grep -d recurse made', 'rg made', 'rg -n made', 'rg -e made', 'ag made', 'fd made', 'fd']

describe('a search that names no folder', () => {
  it('is judged as one that looks in the working folder', () => {
    for (const search of SEARCHES) for (const cwd of [home, root]) assert.notEqual(judged(search, cwd), null, `${search} in ${cwd}`)
    for (const line of ['find -name x', 'find -type f -name x', 'find ! -name x', 'find \\( -name x \\)']) assert.notEqual(judged(line, home), null, line)
  })

  it('is left alone where the working folder does not hold a key folder, or where a folder is named', () => {
    for (const search of SEARCHES) assert.equal(judged(search, join(home, 'app')), null, search)
    for (const line of ['grep made a.txt', 'grep -r made src', 'rg made src', 'find src -name x', 'fd made src', 'rg -e made src', 'grep -n made', 'rg --files src']) assert.equal(judged(line, home), null, line)
  })

  it('names the folders it looks in, as the words after the pattern', () => {
    assert.deepEqual(foldersSearched('grep', ['-rn', 'made']), [])
    assert.deepEqual(foldersSearched('grep', ['-rn', '-e', 'made', 'a', 'b']), ['a', 'b'])
    assert.deepEqual(foldersSearched('grep', ['-r', '-A', '3', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('rg', ['-g', '*.ts', 'made']), [])
    assert.deepEqual(foldersSearched('fd', ['-e', 'ts', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('find', ['src', 'docs', '-name', 'x']), ['src', 'docs'])
    assert.deepEqual(foldersSearched('find', ['-name', 'x']), [])
    assert.equal(foldersSearched('grep', ['made', 'a']), null)
    assert.equal(foldersSearched('cat', ['a']), null)
  })
})

describe('a relative path, where the folder the shell is in is not known', () => {
  const FRONTS = ['cd $X; ', 'cd "$(x)" && ', 'cd ${X}/y; ']

  it('is refused where its names are the names on the way down to a key folder, from any folder above it', () => {
    const tails = NAMES.map((_name, at) => NAMES.slice(at))
    const patterned = tails.map((tail) => tail.map((name, at) => (at === 0 ? `${name.slice(0, 2)}*` : name)))
    for (const front of FRONTS) {
      for (const tail of [...tails, ...patterned]) {
        for (const reader of ['cat', 'head -c 3', 'grep made']) assert.notEqual(judged(`${front}${reader} ${tail.join('/')}/one.key`), null, `${front}${reader} ${tail.join('/')}`)
      }
      for (const tail of [...tails, ...patterned]) for (const search of ['grep -r made', 'rg made', 'find', 'fd made']) assert.notEqual(judged(`${front}${search} ${tail.join('/')}`), null, `${front}${search} ${tail.join('/')}`)
    }
  })

  it('is refused as a folder that a search or a copy of whole folders is given, where it holds a key folder', () => {
    const above = [['.local'], ['.local', 'share'], ['share', 'agency'], ['agency'], ['.lo*', 'share']]
    for (const front of FRONTS) for (const folder of above) {
      for (const program of ['grep -r made', 'rg made', 'find', 'fd made', 'cp -r', 'rsync -a', 'tar cf out.tar']) assert.notEqual(judged(`${front}${program} ${folder.join('/')} out`), null, `${front}${program} ${folder.join('/')}`)
    }
  })

  it('is refused for a write whose names are the names on the way down to the message store', () => {
    for (const front of FRONTS) for (const path of ['talk/x', 'talk/inbox/x', 't*/inbox/x', 'ta*/x', 'scrum/talk/x', '.claude/scrum/talk/x', '.cl*/scrum/ta*/x']) assert.notEqual(judged(`${front}echo x > ${path}`), null, `${front}${path}`)
  })

  it('leaves ordinary work in a project alone: no name on the way, a pattern with no name written out, a folder with no name', () => {
    const ordinary = ['grep -rn made src docs', 'grep -r made .', 'grep -r made', 'rg made', 'rg made src/*', 'cat a*.txt', 'cat *', 'cat src/a.ts', 'echo x > build/out.txt', 'echo x > a.txt', 'find src -name x', 'cp -r src out', 'grep -rn made *', 'ls .claude', 'cat share.txt']
    for (const front of FRONTS) for (const line of ordinary) assert.equal(judged(`${front}${line}`), null, `${front}${line}`)
  })

  it('is told by the names, from the folder where the path ends or goes on', () => {
    const guarded = [KEYS]
    assert.equal(mayLeadTo('agency/agent-keys/one.key', guarded, 'reach'), true)
    assert.equal(mayLeadTo('agency', guarded, 'reach'), false)
    assert.equal(mayLeadTo('agency', guarded, 'hold'), true)
    assert.equal(mayLeadTo('agency/other', guarded, 'hold'), false)
    assert.equal(mayLeadTo('*', guarded, 'hold'), false)
    assert.equal(mayLeadTo('*/*', guarded, 'hold'), false)
    assert.equal(mayLeadTo('../agency/agent-keys', guarded, 'reach'), true)
    assert.equal(mayLeadTo('.', guarded, 'hold'), false)
  })
})
