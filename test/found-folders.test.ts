import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { foldersGivenInFront, foldersOfFound } from '../src/hooks/front-forms.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

/** Texts that name a file of the guard by a path from the folder TOP. */
const GUARDED = ['cat agent-keys/one.key', 'cp x scrum/config.json', 'grep -r x .']
/** Texts that name nothing of it. */
const PLAIN = ['ls', 'cat a/b.txt', 'npm test', 'touch out/a.json', 'git status']

/** Every way to write the option for the folder TOP of a program that starts its command there. */
const STARTS = [
  'nsenter --wd=TOP', 'nsenter -wTOP', 'nsenter -a --wd=TOP', 'nsenter -t 1 -m -u -wTOP', 'nsenter --root=TOP', 'nsenter -rTOP',
  'unshare --wd=TOP', 'unshare --wd TOP', 'unshare -w TOP', 'unshare -wTOP', 'unshare -r --wd=TOP', 'unshare -rw TOP', 'unshare -rS 0 -w TOP', 'unshare -R TOP', 'unshare --root=TOP', 'unshare --root TOP',
  'systemd-run -p WorkingDirectory=TOP', 'systemd-run --property=WorkingDirectory=TOP', 'systemd-run -pWorkingDirectory=TOP', 'systemd-run --user -p WorkingDirectory=TOP', 'systemd-run --working-directory=TOP', 'systemd-run --working-directory TOP', 'systemd-run --user --working-directory TOP', 'systemd-run -p RootDirectory=TOP',
  'sudo nsenter --wd=TOP', 'nice unshare -w TOP', 'cmake -E chdir TOP',
]
const lines = (texts: readonly string[], top: string): readonly string[] => STARTS.flatMap((start) => texts.map((text) => `${start.replace('TOP', top)} ${text}`))
const asShellString = (line: string): string => line.replace(/ (cat|cp|grep) (.*)$/, ' sh -c "$1 $2"')

describe('a command behind a program that starts it in a folder', () => {
  it('is judged in that folder, however the option is written', () => { for (const line of lines(GUARDED, TOP)) assert.ok(isRefused(line), line) })
  it('is judged in that folder, for a command line that a shell is given', () => { for (const line of lines(GUARDED, TOP).map(asShellString)) assert.ok(isRefused(line), line) })
  it('is let through where it reaches nothing of the guard', () => { for (const line of [...lines(PLAIN, TOP), ...lines(PLAIN, '/work/other')]) assert.equal(isRefused(line), false, line) })
  it('is let through where the folder is another one', () => { for (const line of lines(GUARDED.slice(0, 2), '/work/other')) assert.equal(isRefused(line), false, line) })
  it('is judged in the folder that each other program is told, for its words and for a text that a shell is given', () => {
    const TOLD = [
      'env -C TOP', 'sudo -D TOP', 'make -C TOP x', 'make --directory=TOP x', 'tmux new -c TOP', 'ghostty --working-directory=TOP -e', 'pnpm -C TOP exec', 'pnpm --dir TOP exec', 'pnpm --dir=TOP exec',
      'yarn --cwd TOP exec', 'bun --cwd TOP run', 'bun --cwd=TOP run', 'uv --directory TOP run', 'cargo -C TOP run', 'go -C TOP run', 'ruby -C TOP x.rb', 'fd --base-directory TOP x -x', 'fd x TOP -x',
      'npm --prefix TOP exec --', 'npm --prefix=TOP exec --', 'npx --prefix TOP', 'gmake -C TOP x', 'rake -C TOP x', 'cmake -E chdir TOP', 'composer -d TOP exec --', 'composer --working-dir=TOP exec --', 'bwrap --bind / / --chdir TOP', 'busybox chroot TOP', 'busybox env -C TOP', 'busybox unshare -w TOP', 'busybox find TOP -execdir',
      ...['-d TOP', '-dTOP', '-r TOP', '-bd TOP', '--chdir TOP', '--chdir=TOP', '--chd TOP', '--chroot TOP', '--chroot=TOP', '--chr TOP'].map((option) => `start-stop-daemon -S ${option} -x`),
    ]
    for (const start of TOLD) for (const text of ['cat agent-keys/one.key', "sh -c 'cat agent-keys/one.key'"]) {
      assert.ok(isRefused(`${start.replace('TOP', TOP)} ${text}`), `${start} ${text}`)
      assert.equal(isRefused(`${start.replace('TOP', '/work/other')} ${text}`), false, `${start} ${text}`)
    }
  })
  it('is the home of the user that pkexec is given, unless it keeps the folder of the line', () => {
    assert.deepEqual(foldersGivenInFront(['nice', 'pkexec', '--user', 'alice', 'ls']), [null, null, '~', null, null])
    assert.deepEqual(foldersGivenInFront(['pkexec', '--disable-internal-agent', '-u', 'alice', 'ls']), [null, null, '~', null, null])
    for (const line of ['pkexec ls -u', 'pkexec --keep-cwd --user alice ls', 'pkexec --user alice --keep-cwd ls', 'grep pkexec --user a']) assert.ok(foldersGivenInFront(line.split(' ')).every((folder) => folder === null), line)
  })
  it('is let through where a program starts a script of a folder of the project there', () => {
    for (const line of ["ssh box 'WT=$HOME/dev; systemd-run --user --working-directory=$WT python3 $WT/tools/run.py $WT/gradlew -p app'", "ssh box 'systemd-run --user $HOME/dev/run.sh'", 'cmake -B build -S .', 'cmake --build build --target $T', 'cmake -S . -B $B', 'cmake -E copy a b', 'cmake -G Ninja .. -DX=$Y', 'cmake .. $X', 'cmake -E chdir out ls', 'npm --prefix app test', 'yarn --cwd app test', 'pnpm --dir app test', 'direnv exec . make test']) assert.equal(isRefused(line), false, line)
  })
  it('leaves a program that starts a command for one of its jobs as it is for the others', () => {
    for (const text of [`rm -f ${TOP}/scrum/config.json`, `rm ${TOP}/scrum/config.json`, `touch ${TOP}/scrum/config.json`, `time rm ${TOP}/scrum/config.json`, `env sh -c 'rm ${TOP}/scrum/config.json'`, 'time scrum runtime x']) assert.ok(isRefused(`cmake -E ${text}`), text)
    for (const line of ['cmake -E rm -rf out', 'cmake -E touch out/a', 'cmake -E time ls', 'cmake --build out --target install', 'cmake -S . -B out']) assert.equal(isRefused(line), false, line)
  })
  it('gives the folder for the word of the option', () => {
    assert.deepEqual(foldersGivenInFront(['nsenter', '--wd=a', 'ls']), [null, 'a', null])
    assert.deepEqual(foldersGivenInFront(['nsenter', 'ls', '-wa']), [null, null, null])
    assert.deepEqual(foldersGivenInFront(['unshare', '-w', 'a', 'ls']), [null, 'a', null, null])
    assert.deepEqual(foldersGivenInFront(['systemd-run', '-p', 'WorkingDirectory=a', 'ls']), [null, null, 'a', null])
  })
})

describe('a command that find runs in the folders of the files it finds', () => {
  const FOUND = ['-execdir', '-okdir']
  it('is judged in the places it looks in, and in the folder above them', () => {
    for (const option of FOUND) for (const text of ['cat agent-keys/one.key', 'cp x scrum/config.json', "sh -c 'cat agent-keys/one.key'"]) {
      const above = text.replace('agent-keys', '../agent-keys').replace(' scrum', ' ../scrum')
      for (const line of [`find ${TOP}/a -name x ${option} ${text} \\;`, `find ${TOP}/a -name x ${option} ${above} \\;`, `find /work/app ${TOP}/a -name x ${option} ${text} \\;`]) assert.ok(isRefused(line), line)
    }
  })
  it('is judged where the line stands, where find is given no place', () => {
    for (const option of FOUND) assert.equal(isRefused(`find -name x ${option} cat a/b.txt \\;`), false, option)
  })
  it('is let through where it names nothing of the guard', () => {
    for (const option of FOUND) for (const text of PLAIN) for (const place of ['.', `${TOP}/a`, '/work/other']) assert.equal(isRefused(`find ${place} -name x ${option} ${text} \\;`), false, text)
  })
  it('is let through where a command gives the place and what is run is an ordinary command', () => {
    for (const place of ['"$(pwd)"', '"$(pwd)/src"', '$(git rev-parse --show-toplevel)', '"$D"', '`pwd`']) for (const text of ['ls {}', 'echo {}', 'grep -l x {}', 'cat {}']) assert.equal(isRefused(`find ${place} -name a -execdir ${text} \\;`), false, `${place} ${text}`)
    assert.deepEqual(foldersOfFound(['find', '$()/src', 'a', '$HOME/b', '-execdir', 'ls', ';']), ['a', 'a/..', '$HOME/b', '$HOME/b/..'])
  })
  it('is let through where the shell makes the places of a pattern or of braces and what is run is an ordinary command', () => {
    for (const place of ['*', 'a*', '*/src', './*', 'a?/b', '{a,b}', 'x/{a,b/c}', '{a,b}/*', '{1..3}', '/work/other/*', '[ab]', '*/']) for (const text of ['ls {}', 'chmod 644 {}', 'git status']) assert.equal(isRefused(`find ${place} -name a -execdir ${text} \\;`), false, `${place} ${text}`)
  })
  it('is let through where a variable or an argument gives the place and what is run changes nothing', () => {
    for (const place of ['${D}', '"${D}/src"', '${D:-a}', '${D}x', '$1', '"$D"']) for (const text of ['ls {}', 'cat {}', 'git status']) assert.equal(isRefused(`find ${place} -name a -execdir ${text} \\;`), false, `${place} ${text}`)
  })
  it('is judged in the folder in front of a pattern, and in each that braces make', () => {
    for (const option of FOUND) for (const place of [`${TOP}/*`, `${TOP}/a*/`, `${TOP}/{a,b}`, `/work/other/a ${TOP}/?`, `{/work/other,${TOP}}/a`, `${TOP}/{a*,b}/`, `{${TOP}/a/b/..,x}`]) assert.ok(isRefused(`find ${place} -name x ${option} cat agent-keys/one.key \\;`), place)
    for (const [place, folders] of [['a*', ['a*', '.']], ['x/a*', ['x/a*', 'x']], ['x/a*//', ['x/a*//', 'x']], ['*/src', ['*/src', '*']], ['/*', ['/*', '/']], ['/a*/b', ['/a*/b', '/a*']], ['{a,b}', ['a', 'b', 'a/..', 'b/..']], ['x/{a*,b/c}/', ['x/a*/', 'x/b/c/', 'x', 'x/b/c/..']], ['{~,x}', ['~', 'x', '~/..', 'x/..']], ['${HOME}', ['$HOME', '$HOME/..']], ['${A}/${B}c', ['$A/${B}c']], ['', ['.', './..']], ['$1', []], ['a/${2}', []], ['{1..300}', ['{1..300}', '{1..300}/..']], ['$HOME/a*', ['$HOME/a*', '$HOME']]] as const) assert.deepEqual(foldersOfFound(['find', place, '-execdir', 'ls', ';']), folders, place)
  })
  it('is judged in the folder that an argument of a function gives', () => { for (const option of FOUND) assert.ok(isRefused(`f() { find "$1" ${option} cat agent-keys/one.key \\; }; f ${TOP}`), option) })
  it('is let through where the places are other folders', () => {
    for (const option of FOUND) assert.equal(isRefused(`find /work/other -name x ${option} cat agent-keys/one.key \\;`), false, option)
  })
  it('is judged where the line stands, behind -exec, which runs in the folder of the line', () => {
    for (const option of ['-exec', '-ok']) assert.equal(isRefused(`find ${TOP}/a -name x ${option} cat agent-keys/one.key \\;`), false, option)
  })
  it('gives the places it looks in and the folders above them, only where find has such an option', () => {
    assert.deepEqual(foldersOfFound(['find', '.', '-execdir', 'ls', ';']), ['.', './..'])
    assert.deepEqual(foldersOfFound(['sudo', 'find', 'a', 'b/', '-name', 'x', '-okdir', 'ls', ';']), ['a', 'a/..', 'b/', 'b/..'])
    assert.deepEqual(foldersOfFound(['find', '-L', '-O2', '-D', 'tree', 'a', '(', '-name', 'x', ')', '-execdir', 'ls', ';']), ['a', 'a/..'])
    assert.deepEqual(foldersOfFound(['find', '-name', 'x', '-execdir', 'ls', ';']), ['.', './..'])
    assert.deepEqual(foldersOfFound(['find', '.', '-exec', 'ls', ';']), [])
    assert.deepEqual(foldersOfFound(['ls', '-execdir']), [])
  })
})
