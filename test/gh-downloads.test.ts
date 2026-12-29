import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { foldersOfDownload } from '../src/hooks/gh-downloads.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = join(homedir(), 'made-up-folder')
const HARNESS = join(TOP, 'scrum')
const KEYS = join(TOP, 'agent-keys')
const judged = (command: string, cwd = '/work/app'): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })
const refused = (lines: readonly string[], cwd?: string): void => { for (const line of lines) assert.notEqual(judged(line, cwd), null, line) }
const allowed = (lines: readonly string[], cwd?: string): void => { for (const line of lines) assert.equal(judged(line, cwd), null, line) }
const into = (lines: readonly string[], folder: string): readonly string[] => lines.map((line) => line.replaceAll('@', folder))
const placesOf = (line: string): readonly string[] => foldersOfDownload(line.split(' ').map((word) => (word === "''" ? '' : word))).map(({ place }) => place)

/** Lines that name the folder (`@`) they download into, by what they download. */
const RELEASE = [
  'gh release download v1 --dir @', 'gh release download v1 --dir=@', 'gh release download --dir @ v1', 'gh release download v1 -D @', 'gh release download v1 -D@', 'gh release download v1 -D=@', 'gh release download v1 --dir /tmp/x --dir @', 'gh release -R a/b download --dir @', 'gh release --dir @ download v1',
  'gh release --repo=a/b download --dir @', 'gh --dir=@ release download v1', 'gh -D@ release download v1', 'gh --dir @ release download v1', 'gh -D @ release download v1', "gh release download -p '*.zip' --clobber --dir @", 'GH_REPO=a/b gh release download v1 --dir=@', 'd=@; gh release download v1 --dir "$d"',
]
const RUN = ['gh run download 1 --dir @', 'gh run download 1 --dir=@', 'gh run download 1 -n logs -D @', 'gh run download --name logs --dir @ 1', 'gh run -R a/b download 1 --dir=@', 'gh --dir=@ run download 1', 'gh run download 1 -p a -p b --dir @']

/** Lines that name no folder for certain, and so may write in the one they are in. */
const HERE = [
  'gh release download v1', "gh release download v1 -p '*.zip' --clobber", 'gh release download v1 --skip-existing', 'gh release download -A zip', 'gh release -R a/b download v1', 'gh --repo=a/b release download v1', 'gh -Ra/b release download v1', 'gh --repo a/b release download v1', 'gh release --repo=run download v1', 'gh release --repo run download v1', 'gh release -R run download v1', 'gh release download download', 'gh run download 1', 'gh run download 1 -n logs', 'gh run download', 'gh --name=a run download 1',
  'gh release download v1 --dir .', "gh release download v1 --dir ''", 'gh release download v1 --dir=', 'gh release download --dir= /tmp/x', 'gh release download v1 --dir "$X"', 'gh release download v1 --dir ./$X', 'gh release download v1 --dir $X/..', 'gh release download v1 --dir out/${X:-..}', 'gh release download v1 --dir $X/$Y', 'gh release download v1 -O "$X"', 'gh release download v1 --dir /tmp/x --dir "$X"',
  // The word behind an option is its value, and behind `--` no option stands.
  'gh release download v1 -p --dir', 'gh release download v1 -p -D', 'gh release download v1 -R --dir=/tmp/x', 'gh release download -- --dir=/tmp/x', 'gh release download v1 --dir/tmp/x', 'gh release download v1 --a-new-one /tmp/x --dir /tmp/x', 'gh run download 1 --output /tmp/x', 'gh run download 1 -A --dir=/tmp/x',
]
/** Lines that write elsewhere, or nothing. */
const ELSEWHERE = [
  'gh release download v1 --dir /tmp/x', 'gh release download v1 --dir=/tmp/x', 'gh release download v1 -D/tmp/x', 'gh release download v1 --dir . --dir /tmp/x', 'gh release download v1 --dir ~/dl', 'gh release download v1 --dir out', 'gh release download v1 --dir ~/dl/$X', 'gh release download v1 --dir ~/.dl', 'gh release download v1 --dir ~/.cache/$X', 'gh release download v1 --dir ../out/${X}', 'gh release download v1 --dir=/tmp/$X', 'gh release download v1 --dir out/$X', 'gh release download v1 --dir $X/out', 'gh release download v1 --dir "${X:-/tmp}/out.d/"', 'x=/tmp/x; gh run download 1 --dir "$x/out"', 'gh release download v1 --dir "../../out/${X}/a"', 'gh release download v1 -O /tmp/a.zip',
  'gh release download v1 --output=/tmp/a.zip -A zip', 'gh release download v1 -O -', 'gh release download v1 --clobber --skip-existing --allow-escape-sequences --dir /tmp/x', "gh release download v1 -R a/b -p '*.zip' -A zip --dir /tmp/x", 'gh release download v1 --repo a/b --pattern a --archive zip --dir /tmp/x', 'gh run download 1 -R a/b -n a -p b --dir /tmp/x', 'gh run download 1 --repo a/b --pattern b --dir /tmp/x', 'gh run download 1 -D/tmp/x', 'gh run download 1 --name=a --dir /tmp/x',
  'gh release view v1', 'gh release view download', 'gh run view download', 'gh run rerun download', 'gh search code run download', 'gh release list', 'gh run list', 'gh run view 1 --log', 'gh attestation download a.zip -R a/b', 'gh pr create --title download --body "release download"', 'gh --repo=a/b issue create --title release download',
]

describe('the folder that `gh` downloads into', () => {
  it('is judged as written where an option names it', () => {
    for (const folder of [HARNESS, join(HARNESS, 'talk'), KEYS]) refused(into([...RELEASE, ...RUN], folder))
    refused(into([...RELEASE, ...RUN], '~/made-up-folder/scrum'))
    refused(into([...RELEASE, ...RUN], 'scrum'), TOP)
    for (const folder of ['out', './out', '/work/other', '/tmp/x']) allowed(into([...RELEASE, ...RUN], folder))
  })

  it('may be one above a guarded one, where the paths below it are not shown', () => {
    const above = dirname(homedir())
    for (const folder of [TOP, homedir(), above, '/']) refused(into(RUN, folder))
    refused(['gh run download 1'], above)
    // The files of a release stand in the folder itself.
    allowed(into(RELEASE, above))
    allowed(['gh release download v1'], above)
  })

  it('is the one the line is in where none is named for certain', () => {
    refused(HERE, HARNESS)
    refused(HERE.map((line) => `cd ${HARNESS} && ${line}`))
    allowed(HERE)
  })

  it('is not the one the line is in where the line names another, or downloads nothing', () => {
    allowed(ELSEWHERE, HARNESS)
    allowed(ELSEWHERE)
  })

  it('is the last one that an option names', () => {
    assert.deepEqual(placesOf('release download --dir a --dir b'), ['b'])
    assert.deepEqual(placesOf("release download --dir a --dir ''"), ['', '.'])
    assert.deepEqual(placesOf('run download'), ['.'])
    assert.deepEqual(placesOf('release view'), [])
  })

  it('keeps the folder the line is in where the words do not say another one', () => {
    assert.deepEqual(placesOf('release download --dir out/${X:-..}'), ['out/${X:-..}', '.'])
    assert.deepEqual(placesOf('release download --dir $X/..'), ['$X/..', '.'])
    assert.deepEqual(placesOf('release download -- --dir=/tmp/x'), ['.'])
  })

  it('is found in time in a line of many words', () => {
    const before = process.cpuUsage()
    for (const words of [Array(100_000).fill('-D'), Array(100_000).fill('--dir=a/'), ['--dir', `${'a/'.repeat(100_000)}!`], ['--dir', `${'../'.repeat(100_000)}!`], ['--dir', `${'$a/'.repeat(100_000)}!`]]) foldersOfDownload(['release', 'download', ...words])
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 5, `${(user + system) / 1e6} s`)
  })
})
