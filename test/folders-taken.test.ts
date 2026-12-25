import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { foldersTaken, TAKEN_REASON } from '../src/hooks/folders-taken.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made, read or removed in them. */
const TOP = '/made-up/top/alice'
const STATE = `${TOP}/tools/scrum`
const KEYS = `${TOP}/keys/agent-keys`
const reasonOf = (command: string, cwd = '/work/app', isStoreGuarded = true): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(STATE), { isStoreGuarded, isRuntimeGuarded: isStoreGuarded, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: isStoreGuarded })
/** The same where no key is guarded: one is kept from more tools than those that take a folder away. */
const isTaken = (command: string, cwd = '/work/app'): boolean => selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(STATE), { isStoreGuarded: true, keys: null, refusesUnknownTargets: true }) !== null
const isRefused = (command: string, cwd?: string, isStoreGuarded?: boolean): boolean => reasonOf(command, cwd, isStoreGuarded) !== null

/** Every way to take the folder at `@` away. */
const TAKES = [
  'rm -rf @', 'rm -r @', 'rm -R @', 'rm -fr @/', 'rm --recursive --force @', 'rm --rec @', 'rm -rf a @ b', 'rm -rf -- @', 'srm -r @', 'trash @', 'gio trash @',
  'mv @ /tmp/x', 'mv -t /tmp @', 'mv --target-directory=/tmp @', 'mv --target-directory /tmp @', 'mv a @ /tmp', 'mv --exchange a @', 'mv -T a @', 'mv -fh a @', 'mv --no-target-directory a @', 'ln -sfn a @', 'ln -sfT a @', 'ln -shf a @', 'ln -sF a @', 'ln -s --force --no-dereference a @',
  'chmod 000 @', 'chmod 0600 @', 'chmod -R 755 @', 'chmod -vR go-w @', 'chmod --recursive 755 @', 'chmod u-w @', 'chmod a-x @', 'chmod -x @', 'chmod -r @', 'chmod -v 000 @', 'chmod go-w,u-r @', 'chmod a=r @', 'chmod u=rw @', 'chmod go-w,u= @', 'chown bob @', 'chown -R bob:staff @', 'chgrp -R staff @', 'chflags uchg @', 'setfacl -m u::r @', 'setfacl -R -m u:bob:r @', 'chattr +i @', 'rename s/a/b/ @', 'rclone sync a @', 'rclone purge @', 'rclone move @ b:c',
  'find @ -delete', 'find -L @ -type f -delete', 'find @ -mindepth 1 -maxdepth 1 -exec rm -rf {} +', 'find @ -exec rm {} \\;', 'find @ -exec sudo rm {} +', 'find @ -exec env A=b rm -rf {} +', 'find @ -exec sh -c "rm {}" \\;', 'find @ -type f | xargs rm', 'find @ -print0 | xargs -0 rm -rf', 'find @ -mtime +3 | xargs -I{} mv {} /tmp', 'echo @ | xargs rm -rf', 'find @ -exec mv {} /tmp \\;', 'find @ -execdir chmod 000 {} \\;', 'find a @ -mtime +30 -delete', 'find -x @ -delete', 'find -LE @ -delete', 'find -f @ -delete', 'find -xf @ -- -delete', 'find -- @ -delete', 'find -D tree @ -delete', 'find -O3 @ -delete', 'find @ -exec shred -u {} +', "find @ -exec perl -e 'unlink shift' {} +", "find @ -exec python3 -c 'os.remove(sys.argv[1])' {} \\;",
  'rsync -a --delete a/ @', 'rsync -a --delete-after . @/', 'rsync -a --delete $A @', 'rsync -a --remove-source-files @ /tmp/x', 'rsync -a --delete a/ @ --exclude .git', 'rsync -a --delete a/ @ -e ssh', 'rclone -v sync a @', 'rclone bisync @ b:c', 'rclone --config c sync a @', 'rclone sync a @ --config c', '7z a -sdel a.7z @', 'install -d -m 000 @', 'install -d -m0600 @', 'install -d --mode=000 @', 'install --directory -o bob @', 'git -C @ clean -fdx', 'cd @; git clean -fd', 'git clean -fdx @', 'git -C @ clean -fdx -e x', 'cd @ && git clean -fdx --exclude x', 'git -C @ clean -fdxe x', 'git worktree move @ x', 'git rm -r @ -- --cached', 'git rm -r -- -e @', 'git clean -fdx -- -e @', 'git clean -fdx -e -- @', 'chmod a=rx @', 'chmod =rx @', 'git rm -r --cached --no-cached @', 'git mv --cached @ x', 'git worktree remove --force @', 'git rm -rf @', 'git mv @ b', 'zip -rm a.zip @', 'tar --remove-files -cf a.tar @',
]
/** The lines that hold one of them: at the top, in a group, a condition, a function, a text for a shell, and behind another program. */
const AROUND = ['@', 'ls; @', '{ @; }', 'if ls; then @; fi', 'f() { @; }; f', "sh -c '@'", 'sudo @', 'env A=b @']

describe('a line that takes a folder away', () => {
  const folders = [STATE, KEYS, dirname(STATE), dirname(KEYS), TOP, dirname(TOP), '/made-up', '/']
  it('is refused for each folder that holds a guarded file, up to the root', () => {
    for (const folder of folders) for (const line of TAKES) assert.ok(isRefused(line.replace('@', folder)), line.replace('@', folder))
    for (const line of TAKES) for (const around of AROUND) if (!line.includes('\\') || !around.includes("'")) assert.ok(isRefused(around.replace('@', () => line.replace('@', TOP))), `${around} ${line}`)
  })
  it('is refused for a folder of the keys where the keys alone are guarded, and not for one of the store', () => {
    for (const line of TAKES) assert.ok(isRefused(line.replace('@', TOP), '/work/app', false), line)
    assert.equal(isRefused(`rm -rf ${dirname(STATE)}`, '/work/app', false), false)
  })
  it('is refused however the folder is named', () => {
    for (const line of ['cd /made-up; rm -rf top', 'cd /made-up/top && rm -rf alice', `cd ${TOP}/work; rm -rf ../../alice`, `cd ${TOP}; chmod -R 755 .`, `cd ${TOP}; find . -delete`, `cd ${TOP}; find -delete`, 'env -C /made-up rm -rf top', 'rm -rf /made-up/t*', 'rm -rf /made-up/{a,top}', 'rm -rf /made-up/top/[a-b]lice', 'rm -rf "/made-up/top"', 'D=/made-up/top; rm -rf $D', 'for i in a /made-up/top; do rm -rf $i; done']) assert.ok(isRefused(line), line)
    for (const [cwd, line] of [['/made-up', 'rm -rf top'], [`${TOP}/work`, 'rm -rf ../../alice'], [TOP, 'rsync -a --delete /tmp/a/ .'], [`${TOP}/work`, 'rm -rf {a,../../alice}'], ['/', 'mv made-up x'], ['/made-up', 'ln -sfn /work/top']] as const) assert.ok(isRefused(line, cwd), `${cwd} ${line}`)
  })
  it('is refused for a find that names one of the files, or a pattern of the folder', () => {
    for (const line of [`find ${TOP} -name inbox -exec rm -rf {} +`, `find ${TOP} -path '*/talk/messages/*' -delete`, `cd ${TOP}; find . -path './tools/*' -delete`]) assert.ok(isTaken(line), line)
    for (const line of ['rm -rf /made-up/t*', 'rm -rf /made-up/{a,top}', 'cd /made-up; rm -rf t*']) assert.ok(isRefused(line, '/work/app', false), line)
  })
  it('is refused for the home of the user, where it holds the store', () => {
    const inHome = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(join(homedir(), '.claude', 'scrum')), { isStoreGuarded: true, keys: null })
    for (const line of ['rm -rf ~', 'rm -rf $HOME', 'rm -rf "${HOME}"', 'mv ~ /tmp/x', 'chmod -R 700 ~/', 'find ~ -delete', 'HOME=/a; rm -rf ~', 'rm -rf {~,a}', `rm -rf ~${basename(homedir())}`]) assert.equal(inHome(line), TAKEN_REASON, line)
    for (const line of ['rm -rf ~/work', 'rm -rf ~somebody', 'rm -rf {~/work,a}', 'mv a ~', 'chmod 700 ~', 'mkdir -p ~', 'find ~ -name .DS_Store -delete']) assert.equal(inHome(line), null, line)
  })
})

describe('a line that takes no guarded folder away', () => {
  it('is told by the name that a source has in the place', () => {
    for (const line of ['rsync -a --delete x/top /made-up', 'rsync -a --delete h:top /made-up', 'rsync -a --delete h:x/top /made-up']) assert.ok(isTaken(line), line)
    for (const line of ['rsync -a --delete x/other /made-up', 'rsync -a --delete h:other /made-up']) assert.equal(isTaken(line), false, line)
  })
  it('goes through for another folder', () => {
    for (const folder of ['/work/app/out', `${TOP}/work`, '/made-up/top/bob', '/made-up/topping', 'out', '.', '..', '*', '"$(ls)"']) for (const line of TAKES) { const one = line.replace('@', folder); if (!one.includes('$')) assert.equal(isTaken(one), false, one) }
    assert.equal(isTaken('rm -rf *.log', TOP), false)
    for (const line of ['git -C ../b mv x y', 'git -C .. mv a b', 'git -C .. rm -r out', 'git -C . clean -fdx']) assert.equal(isTaken(line), false, line)
    // Behind `cd -` the folder before the last move is not known, so what it holds is not either.
    assert.equal(isTaken('cd -; git -C .. mv ~-/tools x', `${TOP}/proj/a`), true)
  })
  it('goes through where it reads such a folder, adds to it, or leaves its owner all rights', () => {
    for (const line of ['mkdir -p @', 'touch @', 'mv a @', 'mv a b @/', 'mv --strip-trailing-slashes a @', 'mv -t @ a', 'mv -vt @ a b', 'mv --target-directory @ a', 'mv --target-directory=@ a', 'cp a @', 'rsync -a a/ @', 'rsync -a --delete a @', 'rsync -a --delete a b @', 'ln -s a @', 'ln -sf a @/b', 'ln -sfn @ b', 'rm @', 'chmod 755 @', 'chmod 0700 @', 'chmod go-w @', 'chmod g-w,o= @', 'chmod u+rwx,go-w @', 'chmod u=rwx,go= @', 'chmod =rwX @', 'chmod a=rwx,o-w @', 'install -d @', 'install -d -m 755 @', 'install -m 000 a @', 'git -C @ status', 'git -C @ clean -n', 'git -C @ worktree remove /work/b', 'git -C @ rm a', 'git rm @', 'git worktree add @', 'git worktree lock @', '7z a a.7z @', 'rsync -a --delete @/ b --exclude c', 'rsync -a --delete a/b/ @/work/', '7z a a.7z a', "find @ -name a -exec python3 -c 'os.remove(sys.argv[1])' {} +", "find @ -type f -exec python3 -c 'print(1)' {} +", 'chmod +x @', 'chgrp staff @', 'setfacl -m u:bob:rx @', 'rclone sync @ b:c', 'rclone copy a @', 'rclone move a @', 'chmod -v 755 @', 'rsync -a --delete @/ /tmp/x', 'gio open @', 'cd "$D"; chmod -R 755 ..', 'cd "$D" && rm -rf * # @', 'du -sh @', 'ls -la @', 'echo rm -rf @', "git commit -m 'rm -rf @'", 'zip a.zip b'])
      assert.equal(isTaken(line.replace('@', TOP)), false, line)
  })
  it('goes through where the find in front of xargs leaves the guarded files out', () => {
    for (const line of ["find @ -name '*.log' | xargs rm -rf", 'find @ -type d -name node_modules -print0 | xargs -0 rm -rf', "find @ -name '*.log' | xargs rm", "find @ -name '*.log' | xargs -I{} mv {} /tmp", "find @ -name x -prune -o -name '*.o' -print | xargs rm -rf", "find @ -exec sh -c 'wc -l {}' \\;", 'find @ -exec grep -l rm {} +', 'find @ -type f | xargs ls', "find @ -exec sh -c 'cat {} | trashy' \\;", 'find @ -type f | xargs ls; echo a | xargs rm']) assert.equal(isTaken(line.replace('@', TOP)), false, line)
    for (const line of ["find @ -type f -o -name '*.log' | xargs rm -rf", "find @ -name '*.log' -prune -o -print | xargs rm", "find @ -name '*.json' | xargs rm", "find @ -name '*.log' | xargs rm -rf @", "find @ -name '*.log' | xargs rm; find @ | xargs rm", "find @ -name '*.log' | xargs ls; find @ | xargs chmod 000"]) assert.ok(isTaken(line.replaceAll('@', TOP)), line)
    // The folder of another search counts for a program that takes folders away, whatever names its options ask for.
    for (const line of ["grep -rl x --include='*.log' @ | xargs rm -rf", "rg -l x -g '*.log' @ | xargs mv -t /tmp"]) assert.ok(isTaken(line.replaceAll('@', TOP)), line)
  })
  it('is told for the code of an interpreter by the names that it removes', () => {
    for (const line of [`python3 -c "import shutil; shutil.rmtree('@')"`, `python3 -c "shutil.rmtree(os.path.expanduser('@'))"`, `python3 -c "os.rename('@', 'b')"`, `node -e "fs.rmSync('@', { recursive: true })"`, `perl -MFile::Path -e "rmtree '@'"`, `ruby -e "FileUtils.rm_rf('@')"`, `ruby -e "FileUtils.mv '@', 'b'"`, `ruby -e "FileUtils.remove_dir('@')"`, `python3 -c "pathlib.Path('@').rename('b')"`, `python3 -c "Path('@').resolve().replace('b')"`, `python3 -c "os.replace('@', 'b')"`, `python3 -c "Path('@').replace(join('a', 'b'))"`, `python3 -c "os.renames('@', 'b')"`, `python3 -c "os.removedirs('@')"`, `node -e "fse.removeSync('@')"`, `ruby -e "FileUtils.chmod_R(0, '@')"`, `perl -e "chmod 0, '@'"`, `perl -e "chown 0, '@'"`, `python3 -c "os.chmod('@', 0)"`, `python3 -c "os.chown('@', 0, 0)"`, `python3 -c "shutil.move(src='@', dst='b')"`, `node -e "fs.rmdirSync('@', { recursive: true })"`]) { assert.ok(isTaken(line.replace('@', TOP)), line); assert.equal(isTaken(line.replace('@', '/work/a')), false, line) }
    for (const line of [`python3 -c "p.rename(p.name.replace('/', '_'))"`, `python3 -c "print(os.listdir('${TOP}'))"`, `python3 -c "os.chmod('${TOP}', 0o755)"`, `python3 -c "a.replace('/', '-')"`, `python3 -c "os.path.expanduser('~').replace('/', '-')"`, `python3 -c "str(Path('${TOP}')).replace(os.sep, '-')"`, `node -e "path.resolve('${TOP}').replace(/a/g, 'b')"`, `perl -e "chmod 0755, '${TOP}'"`, `git rm -r -q --cached ${TOP}`, `cd ${TOP} && git rm --cached -r .`, `python3 -c "os.path.join('/', a).replace('b', 'c')"`, `python3 -c "shutil.rmtree('a'); os.listdir('/')"`]) assert.equal(isTaken(line), false, line)
  })
  it('goes through where the tests of find leave the guarded files out', () => {
    const cleared = (tests: string): boolean => foldersTaken(['find', 'a', ...tests.split(' ')], [`${STATE}/config.json`, KEYS]).length > 0
    for (const tests of ['-name .DS_Store -delete', '-iname *.orig -type f -delete', '-type d -name node_modules -exec rm -rf {} +', '( -name a -o -name b ) -delete', '-name a -o -name b -delete', '-name a -exec find {} -delete ;', '-exec find {} -name a -delete ;', '-type f -name *.log -newer x -delete', '-name node_modules* -exec rm -rf {} +', '-name *.pyc -delete', '-name *~ -delete', '-path */out/*.log -delete', '-path *.pyc -delete', '-name test-* -delete', '-name ._* -delete', '-name *cache* -delete', '-name *.log* -delete', '-name *.py? -delete', '-name core.? -delete', '-newer -name -name a -delete', '-printf %p -name a -delete', '-weird -name a -name b -delete', '-exec echo + {} ; -name a -delete', '-fprintf a b -name a -delete', '-name package-lock.json -delete', '-name x -prune -o -name b -delete', '( -type f -name a ) -delete', '-type d -empty -delete', '-path */node_modules/* -delete', '-path /made-up/top/alice/work/* -delete', '-path ./work/*.o -delete', '-path *.orig -delete', '-path **/out/a -delete', '-name a ( -type f -o -type l ) -delete', '-name a ( -type f -delete )', '-name config.json', '-name config.json -exec cat {} ;', '-type f -exec chmod 755 {} +', '! -type d -name a -delete', '-delete-not', '! ! -name a -delete', '-type f -exec mv b c ;', '-exec mv b {} ; -print', '-exec mv b {} + -print']) assert.equal(cleared(tests), false, tests)
    for (const tests of ['-delete', '-name config.json -delete', '-name *.json -delete', '-name CONFIG.JSON -delete', '-name tools -exec rm -rf {} +', '-name conf[i]g.json -delete', '-name conf?g.json -delete', '-name conf\\ig.json -delete', '-exec echo -empty ; -delete', '-exec echo -empty {} + -delete', '-exec echo + -empty ; -delete', '-exec true -name x ; -exec rm -rf {} +', '-printf -empty -delete', '-newer -empty -delete', '-newermt -empty -delete', '-fprintf a -empty -delete', '-weird -empty -delete', '-weird -delete', '( -weird ) -name a -o -delete', '-name []c]onfig.json -delete', '-name [!]]onfig.json -delete', '-name [[:alpha:]]onfig.json -delete', '-path *?config.json -delete', '-path *[/]config.json -delete', '-path *scrum?config.json -delete', '-name *.jsonl -delete', '-name *.key -delete', '-name one.key -delete', '-name *y -delete', '-name *.PEM -delete', '-name 0a* -delete', '-name *.js?n -delete', '-name *.jso?l -delete', '-name *.j*l -delete', '-name *.json? -delete', '-name *.*l -delete', '-name *l -delete', '-name r-*l -delete', '-path */top/al*zz -delete', '( -name a -weird ) -delete', '-name *.k?y -delete', '! -ok echo {} + -empty ; -delete', '-name 0123456789abcdef0123 -delete', '-name 0123456789abcdef.json -delete', '-name r-2026* -delete', '-name feed.jsonl -delete', '-path *.key -delete', '-path */*.jsonl -delete', '-path *agent-keys*x -delete', '-path */top/alice -exec rm -rf {} +', '-name * -delete', '! -name a -delete', '-not -name a -delete', '-name a -o -delete', '-delete -name a', '( -name a -o -type f ) -delete', '( -type f -o -name a ) -delete', '! ( -name a ) -delete', '-name a -o -name b -o -type f -delete', '-name a , -delete', '-path */scrum/* -delete', '-path ./tools/* -delete', '-path ../alice/tools/* -delete', '-path alice/tools/scrum/* -delete', '-ipath */TOOLS/* -delete', '-wholename */agent-keys/one.key -delete', '-path /made-up/* -delete', '-size +1M -delete', '-regex x -delete', '-type f -exec rm {} ;', '-type f -exec mv {} b ;', '-type f -ok rm {} ;', '-name a -exec ls {} ; -o -delete', '-exec find {} -delete ;', '-type d -exec find {} -type f -exec rm {} + ;', '( -name a -o -name b ) -o -delete']) assert.ok(cleared(tests), tests)
    assert.deepEqual(foldersTaken(['find', '-delete'], []), ['.'])
    assert.deepEqual(foldersTaken(['find', 'a', '-name', 'keys', '-delete'], ['/a/Keys']), ['a'])
    assert.deepEqual(foldersTaken(['find', '-H', 'a', 'b', '-delete'], []), ['a', 'b'])
  })
  it('is told in time for a long line', () => {
    const many = (count: number, one: string): string => Array.from({ length: count }, () => one).join(' ')
    const before = process.cpuUsage()
    for (const line of [`rm -rf ${many(4_000, 'a')}`, `find a ${many(8_000, '( -name a')} -delete`, `find a ${many(8_000, '-name a -o')} -delete`, `find a -name ${'*a'.repeat(4_000)} -delete`, `chmod ${'u+r,'.repeat(20_000)}x a`, `find a ${many(3_000, '-exec ls {} +')} -delete`, many(2_000, 'rm -rf a;'), `python3 -c "rm${' '.repeat(100_000)}x'"`, `python3 -c "rm(${'path'.repeat(25_000)}'"`, `python3 -c "${'path(\''.repeat(20_000)}"`, `find a ${many(4_000, "-path '*a*b*c*'")} -delete`, `find a -path '${'*a'.repeat(20_000)}' -delete`, `python3 -c "${'rm('.repeat(30_000)}'"`]) isRefused(line)
    foldersTaken(['find', 'a', ...many(500, '-exec find a').split(' '), '-delete'], [`${TOP}/x`])
    assert.ok(process.cpuUsage(before).user / 1e6 < 20)
  })
})
