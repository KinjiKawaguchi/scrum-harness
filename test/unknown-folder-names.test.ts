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
const SEARCHES = ['grep -rne made', 'grep -rnA 3 made', 'grep -rnA3 made', 'grep -rf made', 'grep -r --context 3 made', 'grep -r --binary-files text made', 'grep -drecurse made', 'grep --directories=recurse made', 'grep --recurs made', 'grep made -r', 'egrep -r made', 'zgrep -rn made', 'rg -ne made', 'rg --color never made', 'fd made --exec cat', 'fd -He made', 'fd --changed-within 9d made', 'grep -r made', 'grep -rn made', 'grep -R made', 'grep --recursive made', 'grep -d recurse made', 'rg made', 'rg -n made', 'rg -e made', 'ag made', 'fd made', 'fd']

describe('a search that names no folder', () => {
  it('is judged as one that looks in the working folder', () => {
    for (const search of SEARCHES) for (const cwd of [home, root]) assert.notEqual(judged(search, cwd), null, `${search} in ${cwd}`)
    for (const line of ['find -name x', 'find -type f -name x', 'find ! -name x', 'find \\( -name x \\)']) assert.notEqual(judged(line, home), null, line)
  })

  it('is left alone where the working folder does not hold a key folder, or where a folder is named', () => {
    for (const search of SEARCHES) assert.equal(judged(search, join(home, 'app')), null, search)
    for (const line of ['grep made a.txt', 'grep -r made src', 'rg made src', 'find src -name x', 'fd made src', 'rg -e made src', 'grep -n made', 'rg --files src', 'grep -rne made src', 'grep -rnA 3 made src', 'grep -er a.txt', 'egrep made a.txt', 'rg --version', 'fd --help', 'find -L src -name x', 'fd made src --exec cat', 'fd made --search-path src']) assert.equal(judged(line, home), null, line)
  })

  it('names the folders it looks in, as the words after the pattern', () => {
    assert.deepEqual(foldersSearched('grep', ['-rn', 'made']), [])
    assert.deepEqual(foldersSearched('grep', ['-rn', '-e', 'made', 'a', 'b']), ['a', 'b'])
    assert.deepEqual(foldersSearched('grep', ['-r', '-A', '3', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('rg', ['-g', '*.ts', 'made']), [])
    assert.deepEqual(foldersSearched('fd', ['-e', 'ts', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('find', ['src', 'docs', '-name', 'x']), ['src', 'docs'])
    assert.deepEqual(foldersSearched('find', ['-name', 'x']), [])
    assert.deepEqual(foldersSearched('find', ['-L', 'src', '-name', 'x']), ['src'])
    assert.deepEqual(foldersSearched('find', ['-f', 'src', 'docs', '-name', 'x']), ['src', 'docs'])
    assert.deepEqual(foldersSearched('grep', ['-rne', 'made', '--', '-a']), ['-a'])
    assert.deepEqual(foldersSearched('grep', ['-rnA3', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('grep', ['-r', '--after', '3', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('grep', ['-r', '--regex', 'made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('grep', ['-r', '--regex=made', 'src']), ['src'])
    assert.deepEqual(foldersSearched('fd', ['made', '--search-path', 'src', '-x', 'cat', 'x']), ['src'])
    assert.equal(foldersSearched('grep', ['made', 'a']), null)
    assert.equal(foldersSearched('cat', ['a']), null)
  })
})

describe('a relative path, where the folder the shell is in is not known', () => {
  const FRONTS = ['cd $X; ', 'cd "$(x)" && ', 'cd ${X}/y; ']

  it('is refused where its names are the names on the way down to a key folder, from any folder above it', () => {
    const tails = NAMES.slice(1).map((_name, at) => NAMES.slice(at))
    const patterned = tails.map((tail) => tail.map((name, at) => (at === 0 ? `${name.slice(0, 2)}*` : name)))
    for (const front of FRONTS) {
      for (const tail of [...tails, ...patterned]) {
        for (const reader of ['cat', 'head -c 3', 'grep made']) assert.notEqual(judged(`${front}${reader} ${tail.join('/')}/one.key`), null, `${front}${reader} ${tail.join('/')}`)
      }
      for (const tail of [...tails, ...patterned]) for (const search of ['grep -r made', 'rg made', 'find', 'fd made']) assert.notEqual(judged(`${front}${search} ${tail.join('/')}`), null, `${front}${search} ${tail.join('/')}`)
    }
  })

  it('is refused as a folder that a search or a copy of whole folders is given, where it holds a key folder', () => {
    const above = [['.local', 'share'], ['share', 'agency'], ['.lo*', 'share'], ['x', '..', 'share', 'agency'], ['share', 'x', '..', 'agency'], ['share', 'agency', '**']]
    for (const front of FRONTS) for (const folder of above) {
      for (const program of ['grep -r made', 'rg made', 'find', 'fd made', 'cp -r', 'rsync -a', 'tar cf out.tar']) assert.notEqual(judged(`${front}${program} ${folder.join('/')} out`), null, `${front}${program} ${folder.join('/')}`)
    }
  })

  it('is refused for a write whose names are the names on the way down to the message store', () => {
    for (const front of FRONTS) for (const path of ['talk/inbox/x', 't*/inbox/x', 'scrum/talk/x', 'scr*/ta*/x', '.claude/scrum/talk/x', '.cl*/scrum/ta*/x']) assert.notEqual(judged(`${front}echo x > ${path}`), null, `${front}${path}`)
  })

  it('leaves ordinary work in a project alone: no name on the way, a pattern with no name written out, a folder with no name', () => {
    const ordinary = ['grep -rn made src docs', 'grep -r made .', 'grep -r made', 'rg made', 'rg made src/*', 'cat a*.txt', 'cat *', 'cat src/a.ts', 'echo x > build/out.txt', 'echo x > a.txt', 'find src -name x', 'cp -r src out', 'grep -rn made *', 'ls .claude', 'cat share.txt', 'cat a*/x.ts', 'rm -f a*', 'ls [a-z]*/x', "sed -E 's#^[^/]+/##' a.txt", "sed -E 's#[^/]*/share/##g' a.txt", "grep -oE '^[^/]+/a' a.txt", 'ls [a-z]*', 'cat ../../*/[a-z]*/x.ts', 'echo x > talk/a.md', 'cp -r share out']
    for (const front of FRONTS) for (const line of ordinary) assert.equal(judged(`${front}${line}`), null, `${front}${line}`)
  })

  it('leaves one name alone, also the last one of a key folder: it is a word or a folder of many a project', () => {
    for (const front of FRONTS) for (const name of NAMES) {
      for (const line of [`git commit -m ${name}`, `npm run ${name}`, `ls ${name}`, `grep -rn made ${name}`, `rg made ${name}`, `find ${name} -name x`]) assert.equal(judged(`${front}${line}`), null, `${front}${line}`)
    }
  })

  it('is told by the names, from the folder where the path ends or goes on', () => {
    const guarded = [KEYS]
    assert.equal(mayLeadTo('agency/agent-keys/one.key', guarded, 'reach'), true)
    assert.equal(mayLeadTo('agency', guarded, 'reach'), false)
    assert.equal(mayLeadTo('agency', guarded, 'hold'), false)
    assert.equal(mayLeadTo('share/agency', guarded, 'hold'), true)
    assert.equal(mayLeadTo('agency/agent-keys', guarded, 'inside'), false)
    assert.equal(mayLeadTo('agency/agent-keys/x', guarded, 'inside'), true)
    assert.equal(mayLeadTo('[a-z]*/[a-z]*', guarded, 'hold'), false)
    assert.equal(mayLeadTo('../../../../../../../../../../share/agency', guarded, 'hold'), true)
    assert.equal(mayLeadTo('agency/other', guarded, 'hold'), false)
    assert.equal(mayLeadTo('.local/share/**/one.key', guarded, 'inside'), true)
    assert.equal(mayLeadTo('a/link/../share/agency', guarded, 'hold'), true)
    assert.equal(mayLeadTo('sh[a]re/ag[e]ncy', guarded, 'hold'), true)
    assert.equal(mayLeadTo('a[/agency', guarded, 'hold'), false)
    assert.equal(mayLeadTo('*', guarded, 'hold'), false)
    assert.equal(mayLeadTo('*/*', guarded, 'hold'), false)
    assert.equal(mayLeadTo('../agency/agent-keys', guarded, 'reach'), true)
    assert.equal(mayLeadTo('.', guarded, 'hold'), false)
  })
})
