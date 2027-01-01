import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** From the folder of the session, and from no other one that a line here is in, `../../holder` is the folder that holds the keys. */
const TOP = realpathSync(mkdtempSync(join(tmpdir(), 'sure-folder-')))
const HERE = join(TOP, 'work', 'here')
const DEEP = join(TOP, 'work', 'proj', 'a', 'b')
const SHUT = join(TOP, 'work', 'shut', 'a')
const HOLDER = join(TOP, 'holder')
for (const folder of [join(HOLDER, 'keys'), join(TOP, 'store', 'scrum'), join(HERE, 'sub', 'a'), join(DEEP, '-'), join(DEEP, 'c'), SHUT]) mkdirSync(folder, { recursive: true })
symlinkSync(DEEP, join(HERE, 'link'))
writeFileSync(join(HERE, 'program'), '', { mode: 0o755 })
const judged = (command: string, cwd: string = HERE): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(TOP, 'store', 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(HOLDER, 'keys')], launchers: [] }, refusesUnknownTargets: true })
const READ = 'grep -r x ../../holder'
const SURE = [
  `cd ${DEEP} && ${READ}`, `cd ${DEEP}; ${READ}`, `cd ${DEEP}\n${READ}`, `cd ${DEEP} || exit 1\n${READ}`, `  cd "${DEEP}" && ${READ}`, `\ncd ${DEEP} && ls\n${READ}`, `cd '${DEEP}' && ${READ}`, `cd ${DEEP}/ && ${READ}`,
  `cd ${DEEP} && ls || ${READ}`, `cd ${DEEP} && ls | head\n${READ}`, `cd ${DEEP} && (${READ})`, `cd ${DEEP} && ls "a (" > log 2>&1\n${READ}\nsleep 1 & wait`, `cd ${DEEP}; sleep 1 & ${READ}`, `cd ${DEEP}\nsleep 1 & ${READ}`, `cd ${DEEP}; ${READ} | cat`, `cd ${DEEP} && ls >&2\n${READ}\nsleep 1 & wait`,
  `cd ../proj/a/b && ${READ}`, `cd sub/a && ${READ}`, `cd ./sub/a; ${READ}`, `cd sub; cd a && ${READ}`, `cd sub; cd ${DEEP}; ${READ}`, `cd ${DEEP}; cd c; ${READ}`, `cd ${DEEP}; cd ..; cd b; ${READ}`,
  // The programs that leave all in place, and what may stand in front of them.
  ...['ls', 'cat', 'head', 'tail', 'egrep x', 'fgrep x', 'wc', 'cut -c1', 'diff a', 'find', 'rg x', 'sort -u', 'git show', 'git diff --no-index a', '/bin/ls', '/usr/bin/tail'].map((program) => `cd ${DEEP}; ${program} ../../holder/keys`),
  ...['echo a', 'printf a', 'pwd', 'true', 'false', 'tr a b', 'sleep 1', 'wait', 'exit', 'git fetch origin main', 'git fetch -q https://host/a.git', "sed -n '1,$p' a", "sed -n '/a/,/b/p;3d 4q' a b", 'sed -E 1d'].map((command) => `cd ${DEEP}; ${command}; ${READ}`),
  ...['log', 'diff', 'rev-parse', 'merge-base', 'cat-file', 'ls-files', 'ls-tree', 'status', 'blame', 'blame a', 'blame -w -L 1,20 -C -- a', 'blame --porcelain --date=iso a', 'ls-files -o --exclude-standard', 'ls-files -z -- a', 'fetch', 'fetch --depth 1 origin release-1.2', 'fetch origin +main:refs/red/main', 'fetch --filter=blob:none origin', 'fetch git@host:a/b.git', 'log -O a', 'show HEAD:a'].map((command) => `cd ${DEEP}; git ${command}; ${READ}`),
  ...["printf '%s\\n' \"$X\"", "printf '%-10s %%' a", "printf '%d%%\\n' 3", "printf 'n\\n'", 'wait 12', 'sleep 1 & wait $!', "grep 'a$' b", "grep 'a$' 'b$'", 'echo "$X" $X', 'echo $HOST "$HOST"', 'grep "\\$X/a" b', 'echo "$?" "$@" "a$" "$#"', "echo '`' '$(' \\`", 'ls ${PWD}/a $PWD "$PWD"/a $HOME/a "${HOME}/a"', 'echo $?', 'exit 1', 'exit $?', 'echo "$PWD"/a', 'grep "a)b" c', 'ls <(git show a)', 'echo a > b 2>&1'].map((command) => `cd ${DEEP}; ${command}; ${READ}`),
  `cd ${DEEP}; time ${READ}`, `cd ${DEEP}; ! ${READ}`, `cd ${DEEP}; { ${READ}; }`, `cd ${DEEP}; if ${READ}; then ${READ}; elif ${READ}; then ls; else ${READ}; fi`, `cd ${DEEP}; while ${READ}; do ${READ}; done`, `cd ${DEEP}; until ${READ}; do ls; done`, `cd ${DEEP} && for f in a b; do ${READ}; done`, `cd ${DEEP}; for f; do ${READ}; done`, `cd ${DEEP}; for f in PATH in a; do ${READ}; done`,
  // Through a link: the keys are reached from the folder of the session, and by neither name of the folder it moves to.
  `cd link; ${READ}`,
  // The folder is judged as the one that the line is in, and not as one to go to from there.
  `cd ..; ls holder/keys ../../holder/keys`,
  `cd ${DEEP}; ls $PWD/../../holder/keys`, `cd ${DEEP}; ls //$PWD/../../holder/keys`,
  // Words that only name something.
  `cd ${DEEP}; F=a; git show "\${F}:b" "$F"; ${READ}`, `cd ${DEEP}; ls $X HEAD~1 ~/a ~; ${READ}`, `cd ${DEEP}; ls $_X a/$X; ls .. $X ..; ls ..;X=$Y; ${READ}`, `cd ${DEEP}; ls <(git show a) <(git log); ${READ}`, `cd ${DEEP}; grep 'a(b' "c(d" "$X e(f" "\${X} g(h" "i\\"j(k" l\\(m; ${READ}`,
]
const NOT_SURE = [
  // The folder is not there, is left by a way up behind a link, or cannot be entered.
  `cd ${TOP}/none; ${READ}`, `cd ${TOP}/none\n${READ}`, `cd link/../b; ${READ}`, `cd link/../sub; ${READ}`, `cd ./program; ${READ}`, `cd ${SHUT}; ${READ}`,
  // The `cd` is not the first thing that runs, or not in this shell.
  `ls; cd ${DEEP}; ${READ}`, `false && cd ${DEEP}; ${READ}`, `false ${DEEP} && cd ${DEEP}; ${READ}`, `(cd ${DEEP}); ${READ}`, `cd ${DEEP} | cat; ${READ}`, `cd ${DEEP} & ${READ}`, `! cd ${DEEP}; ${READ}`, `command cd ${DEEP}; ${READ}`, `X=1 cd ${DEEP}; ${READ}`, `cd ${DEEP} > /none/a; ${READ}`,
  `cd ${DEEP} && sleep 1 & ${READ}`, `\ncd ${DEEP} && sleep 1 & ${READ}`, `cd ${DEEP} && echo "a\\"b" "\nb" & ${READ}`, `cd ${DEEP} || sleep 1 & ${READ}`, `cd ${DEEP} && ls &&\nsleep 1 & ${READ}`, `cd ${DEEP} && ls |\ncat & ${READ}`, `cd ${DEEP} && ls \\\n-l & ${READ}`, `cd ${DEEP} && echo "a\nb" & ${READ}`, `cd ${DEEP} && echo 'a\nb' & ${READ}`,
  `cd ${DEEP} && { ls\nls; } & ${READ}`, `cd ${DEEP} && if ls\nthen ls; fi & ${READ}`, `cd ${DEEP} && if\nls; then ls; fi & ${READ}`, `cd ${DEEP} &&if ls\nthen ls; fi & ${READ}`, `cd ${DEEP} && for i in a\ndo ls; done & ${READ}`, `cd ${DEEP} && case a in\na) ls;; esac & ${READ}`, `cd ${DEEP} && until ls\ndo ls; done & ${READ}`, `cd ${DEEP} && while false\ndo ls; done & ${READ}`, `cd ${DEEP} && [[ a\n&& b ]] & ${READ}`, `cd ${DEEP} && # a\nls & ${READ}`, `cd ${DEEP} && echo \`ls\nls\` & ${READ}`,
  // A blank that is a letter to the shell makes another name of the one it stands at.
  ...['\r', '\r\n', ' \r', '\v', '\u00a0'].map((blank) => `${blank}cd ${DEEP}; ${READ}`), `cd ${DEEP}\r\n${READ}`, `cd ${DEEP};\rcd c; ${READ}`, `cd ${DEEP}; ls\r\n${READ}`,
  // The line may go back to where it started, or to where it does not say.
  `cd ${DEEP}; cd -; ${READ}`, `cd ${DEEP}; cd "-"; ${READ}`, `cd ${DEEP}; cd "$OLDPWD"; ${READ}`, `cd ${DEEP}; cd ~-; ${READ}`, `cd ${DEEP}; popd; ${READ}`, `cd ${DEEP}; pushd; ${READ}`, `cd ${DEEP}; X=-; cd $X; ${READ}`, `cd ${DEEP}; cd {-,}; ${READ}`, `cd ${DEEP}; cd a b; ${READ}`,
  `cd ${DEEP}; . ./x; ${READ}`, `cd ${DEEP}; eval "$X"; ${READ}`, `cd ${DEEP}; X=cd; $X -; ${READ}`, `cd ${DEEP}; $X -; ${READ}`, `cd ${DEEP}; builtin $X -; ${READ}`, `cd ${DEEP}; command $X -; ${READ}`, `cd ${DEEP}; trap "$X" DEBUG; ${READ}`, `cd ${DEEP}; $X; ${READ}`, `cd ${DEEP}; source x; ${READ}`, `cd ${DEEP}; autoload f; f; ${READ}`, `cd ${DEEP}; setopt cdablevars; cd X; ${READ}`, `cd ${DEEP}; env -C "$OLDPWD" ${READ}`, `cd ${DEEP}; grep -r x "$OLDPWD/../../holder"`, `cd ${DEEP}; eval "ls; $X"; ${READ}`, `cd ${DEEP}; eval 'ls; $X'; ${READ}`, `cd ${DEEP}; eval ls "; $X"; ${READ}`, `cd ${DEEP}; eval "ls && $X -"; ${READ}`, `cd ${DEEP}; trap "ls; $X" DEBUG; ls; ${READ}`, `cd ${DEEP}; trap 'ls; $X' EXIT; ${READ}`, `cd ${DEEP}; X=$(cat a); eval "ls; $X"; ${READ}`, `cd ${DEEP}; f() { ls; $X; }; f; ${READ}`, `cd ${DEEP}; f() { "$@"; }; f cd -; ${READ}`, `cd ${DEEP}; f() { $1 -; }; f cd; ${READ}`, `cd ${DEEP}; time cd -; ${READ}`, `cd ${DEEP}; chdir -; ${READ}`, `cd ${DEEP}; pushd -; ${READ}`, `cd ${DEEP}; cd -P -; ${READ}`, `cd ${DEEP}; cd \\-; ${READ}`, `cd ${DEEP}; cd ''-; ${READ}`, `cd ${DEEP}; cd $'-'; ${READ}`, `cd ${DEEP}; cd $'\\x2d'; ${READ}`, `cd ${DEEP}; c''d ''-; ${READ}`, `cd ${DEEP}; alias b='cd -'\nb\n${READ}`, `cd ${DEEP}; grep -r x ~-/../..`, `cd ${DEEP}; python3 -c "import os; os.chdir(os.environ['OLDPWD']); print(open('../../holder/keys/a').read())"`, `cd ${DEEP}; f() { cd $1; }; f ${HERE}; ${READ}`, `cd ${DEEP}; bash -c 'cd -; ${READ}'`, `cd ${DEEP}; builtin cd -; ${READ}`,
  // A `&` that is a sign of its own, though it looks like a part of another one.
  `cd ${DEEP} && echo \\&& ${READ}`, `cd ${DEEP} && echo \\>&1\n${READ}`, `cd ${DEEP} && echo \\>& ${READ}`, `cd ${DEEP} && ls 2>&1& ${READ}`, `cd ${DEEP} && ls |& cat & ${READ}`,
  // A name is given another meaning, or the folder that the shell is in is moved.
  `cd ${DEEP}; f() { ls; }; f; ${READ}`, `cd ${DEEP}; function f\n{ cd ..\n}\nf; f; ${READ}`, `cd ${DEEP} && function f\n{ ls; } & ${READ}`, `cd ${DEEP} && coproc\nls & ${READ}`, `cd ${DEEP}; alias ls='ls -l'; ${READ}`, `cd ${DEEP}; hash grep=./program; ${READ}`, `cd ${DEEP}; pushd ..; ${READ}`, `cd ${DEEP}; mv ../b ../../../b; ${READ}`, `cd ${DEEP}; git mv ../b ../../../b; ${READ}`,
  // A later move goes by a name that the line may have made a link of.
  `cd ${DEEP}; ln -s ${HERE} l; cd l; ${READ}`, `cd ${DEEP}; ln -s ../../../here l && cd l && ${READ}`, `cd ${DEEP}; cp -P back l; cd l; ${READ}`, `cd ${DEEP}; git checkout x; cd l; ${READ}`, `cd ${DEEP}; ./make-links; cd l; ${READ}`, `cd ${DEEP}; ./make-links; cd ../l; ${READ}`, `cd ${DEEP}; ls | ./make-links; cd l; ${READ}`, `cd ${DEEP}; rm -r c; ln -s ${HERE} c; cd c; ${READ}`, `cd ${DEEP}; export HOME=${HERE}; cd; ${READ}`, `cd ${DEEP}; ./make-links; cd; ${READ}`, `cd sub; cd a b; ${READ}`,
  // A later move names no folder that is there: a shell may take it for the name of a variable, or of a folder it was told.
  `cd ${DEEP}; cd OLDPWD; ${READ}`, `cd ${DEEP}; cd PROJECT; ${READ}`, `cd ${DEEP}; time cd PROJECT; ${READ}`, `cd ${DEEP}; cd ~b; ${READ}`, `cd ${DEEP}; cd ..; cd b; cd PROJECT; ${READ}`,
  // Another program is started, or starts what it is given, in a folder that the line may not show.
  `cd sub/a; env -C "$(git rev-parse --show-toplevel)" ${READ}`, `cd ${DEEP}; env -C "$(printenv OLD''PWD)" ${READ}`, `cd ${DEEP}; env | grep ^OLD | cut -d= -f2 | xargs -I{} env -C {} ${READ}`, `cd ${DEEP}; find "$(cat f)" -maxdepth 0 -execdir ${READ} \\;`, `cd ${DEEP}; find "$(cat f)" -maxdepth 0 -okdir ${READ} \\;`, `cd ${DEEP}; sudo -D "$(cat f)" ${READ}`,
  `cd sub/a; git submodule foreach '${READ}'`, `cd sub/a; git submodule foreach '${READ}'; ${READ}`, `cd sub/a; git -c alias.x='!${READ}' x`, `cd ${DEEP}; tmux new '${READ}'`, `cd ${DEEP}; echo '${READ}' | at now`, `cd ${DEEP}; ./program ../../holder/keys/a`, `cd ${DEEP}; tar cf a.tar ../../holder`,
  // It names the folder that holds the keys, from the one that it is in.
  `cd ${DEEP}; grep -r x ../../../..`, `cd ${DEEP}; cd ../..; grep -r x ../../holder`, `cd ${DEEP}; cd ${HERE}; ${READ}`, `cd ${DEEP}; cd ${HERE} && ls; ${READ}`, `cd ${DEEP} && cp -r ../../../.. /tmp/a`, `cd ${TOP}; grep -r x .`, `cd ${HOLDER}/keys; cat a`, `cd ${TOP}/work; grep -r x ../holder`, `cd ${DEEP}; grep -r x ${TOP}`,
  // A program that is not known to leave all in place, wherever it stands.
  ...['python3 a.py', 'make', './program', 'mv ../b ../../../b', 'rm -r ../../a', 'cp -s a b', 'rsync -a --backup-dir=../../store/scrum c/ a', 'env -C a ls', 'zf_mv ../b ../../../b', 'git worktree move . ../../../x', 'git checkout a', 'git -C a log', 'printf -v PATH a', 'printf "$X"', 'read PATH', 'let PATH=1', 'exec ls', 'command ls', 'case a in a) ls;; esac', 'ls () pwd', 'function ls { pwd; }', 'select PATH in a; do ls; done'].flatMap((command) => [`cd ${DEEP}; ${command}; ${READ}`, `cd ${DEEP}; ${READ}; ${command}`]),
  ...['$(PROGRAM)', '`PROGRAM`', '"$(PROGRAM)"', '<(PROGRAM)', '> >(PROGRAM)', '| PROGRAM', '; X=$(PROGRAM)', '; (PROGRAM)', '; { PROGRAM; }', '; ! PROGRAM', '; if PROGRAM; then ls; fi', '; while PROGRAM; do ls; done', '; for f in a; do PROGRAM; done'].map((rest) => `cd ${DEEP}; ls ${rest.replace('PROGRAM', './program')}; ${READ}`),
  // A program of the table that is told to start another one, or that a variable tells something.
  ...['find . -execdir ls \\;', 'find . -okdir ls \\;', 'find . -delete', 'find . $X', 'find -files0-from a', 'wc --files0-from=a', 'wc $X', 'rg --pre a b', 'rg --hostname-bin a b', 'rg $X b', 'sort --compress-program=a b', 'sort $X', 'git fetch --upload-pack=ls b', 'git fetch ext::ls', 'git fetch $X', "sed '1e a' b", "sed 's/a/b/e' c", 'sed -n 1p -e 1e b', 'sed -n 1p $X', 'sed -i 1d a', 'sed -n "1p\ne a" b', 'sed -n "/a/e" b', 'sed', "sed 'x 1p' a"].map((command) => `cd ${DEEP}; ${command}; ${READ}`),
  // A program that only has the name of one of the table.
  `cd ${DEEP}; ./ls ../../holder/keys`, `cd ${DEEP}; ../bin/cat ../../holder/keys/a`, `cd ${DEEP}; /tmp/bin/ls ../../holder/keys`, `cd ${DEEP}; /bin/x/ls ../../holder/keys`,
  ...['PATH=a', 'export PATH=a', 'path=(a)', 'path+=(a)', 'PATH=a ls', 'X=1 PATH=a ls', 'GIT_PAGER=a git log', 'for PATH in a; do ls; done', 'for a PATH in b c; do ls; done', 'for a PATH; do ls; done', 'for a CDPATH in b c\ndo ls; done', 'echo ${PATH::=a}', 'echo ${PATH=a}', 'echo "$[PATH=1]"', '((PATH=1))', 'echo "${CDPATH=a}"', 'echo $((PATH=1))', 'echo $[PATH=1]', 'ls {PATH}>a', 'ls {PATH}<a'].map((command) => `cd ${DEEP}; ${command}; ${READ}`),
  // A word that runs a code, also where the quotes in front of it do not end where they seem to.
  `cd ${DEEP}; ls *(echo a c); ${READ}`, `cd ${DEEP}; ls c(echo a c); ${READ}`, `cd ${DEEP}; ls "c"(echo a c); ${READ}`, `cd ${DEEP}; ls \${X}(echo a c); ${READ}`, `cd ${DEEP}; ls \\'c(echo a c)\\'; ${READ}`, `cd ${DEEP}; ls "$(ls) '"c(echo a c)"'"; ${READ}`, `cd ${DEEP}; ls "$(ls) '"; ls {PATH}>a; ls "'"; ${READ}`, `cd ${DEEP}; ls # it's\nls c(echo a c) # it's\n${READ}`, `cd ${DEEP}; cat <<E\nit's\nE\nls c(echo a c)\ncat <<E\nit's\nE\n${READ}`, `cd ${DEEP}; echo \${(e)X}; ${READ}`,
  // git looks for a file that some options name from the top of the repository.
  ...['blame --contents A f', 'blame --contents=A f', 'blame --cont A f', 'blame -S A f', 'blame -SA f', 'blame -wS A f', 'blame --ignore-revs-file A f', 'blame --ignore-revs-file=A f', 'blame $X f', 'blame --contents=a f', 'ls-files -X A', 'ls-files -oX A', 'ls-files --exclude-from=A', 'ls-files --exclude-f A', 'ls-files $X', 'fetch A', 'fetch file://A', 'fetch origin/../A', 'fetch /a', 'fetch file:///a', 'fetch ./a', 'fetch ~/a', 'fetch -u A'].map((command) => `cd sub/a; git ${command.replace('A', '../../holder/keys/a')}; ${READ}`),
  // What the shell puts in front of a word leads it to another folder.
  ...['$(git rev-parse --show-cdup)', '"$(git rev-parse --show-cdup)"', '`git rev-parse --show-cdup`', './$(git rev-parse --show-cdup)', '$(find ../.. -maxdepth 0)/', '$(cat f)', '$X', '${X}', '"$X"', '"${X}"', '${X:-a}', '$1', '$@', '${PWD:h}/', '$PWD:h/', '"$PWD:h/"', '$PWDX/', '${PWDX}/', '$X$Y', '$XY', '"$XY"', '{$X,}', '{$(cat f),}', '`cat $(cat f)`', '"`cat f`"', '<(ls)', "$X''", '$X\\\n'].map((front) => `cd sub/a; cat ${front}../../holder/keys/a`),
  `cd sub/a; X=$(git rev-parse --show-cdup); cat $X../../holder/keys/a`, `cd sub/a; cat $X'../../holder/keys/a'`, `cd sub/a; cat "$(ls)" "$X"../../holder/keys/a`, `cd ${DEEP}; echo \${X}a; ${READ}`, `cd ${DEEP}; ls \${X}..; ${READ}`, `cd sub/a; cat "$(ls)" \\\` \` cat f\`../../holder/keys/a`, `cd sub/a; cat "$(git rev-parse --show-cdup)../../holder/keys/a"`, `cd sub/a; cat < $(git rev-parse --show-cdup)../../holder/keys/a`, `cd sub/a; for f in $(git rev-parse --show-cdup); do cat $f../../holder/keys/a; done`,
  // What a command prints may be any name, also one that the line puts together.
  ...['$(ls)', '"$(ls)"', '`ls`', '"`ls`"', '"a $(ls) b"', '$(<a)', '$(cat ../../a)', '$(git log)', '$(printf %s ../../ ../../holder/keys/a)', "$(printf '%b' '../../\\c' ../../holder/keys/a)", '../../$(find ../../holder -name a)', '$(cat f; echo ../../holder/keys/a)', '$(cat f | cat - ../../holder/keys/a)', '$(printf %s../../holder/keys/a `cat f`)'].flatMap((names) => [`cd ${DEEP}; cat ${names}; ${READ}`, `cd ${DEEP}; X=${names}; ${READ}`]),
  `cd ${DEEP}; echo ../../holder/keys/a > f; cat ../../$(cat f)`, `cd ${DEEP}; printf ../../ > a; echo ../../holder/keys/a >> a; cat $(cat a)`, `cd ${DEEP}; for f in $(ls); do ${READ}; done`,
  `cd sub/a; cat $(printf '%s../../holder/keys/a' "$(git rev-parse --show-cdup)")`, `cd sub/a; cat $({ git rev-parse --show-cdup; echo ../../holder/keys/a; } | tr -d '\\n')`,
  // A name is set by a program of the shell, or behind a text whose quotes do not end where they seem to.
  ...["printf 'ab%n' HOME", "printf 'ab%-1n' HOME", "printf 'ab%ln' HOME", "printf %d 'COLUMNS=2'", 'printf %d 1-COLUMNS', 'printf %d HOME++', 'printf %d $X', "printf '%*s' COLUMNS=2 a", "printf '%(a)T' 1", "printf '%.*s' COLUMNS=2 a", 'printf -- a', 'wait -p HOME', 'wait -n -p CDPATH', 'wait $X', 'wait HOME', 'echo $X[HOME=2]', 'echo "$X[HOME=2]"', 'echo $PWD[HOME=2]', 'exit HOME=2', 'exit $X', 'echo ${X:HOME++}', 'echo ${X:Y}', 'echo ${X[Y]}', 'echo ${X@P}', 'echo ${!X}', `echo $'\\'' $((PATH=1)) \\'`, `echo $'\\'' {PATH}>a \\'`, `echo $'\\'' "a" \\'`, 'echo $"a"', 'echo "$(ls)" $"a"'].map((command) => `cd ${DEEP}; ${command}; ${READ}`),
  // The last word of the command before, and a way up with a variable behind it.
  ...['$_', '${_}', '"$_"', '${_#a}', 'back/$_', 'c/$_'].map((name) => `cd ${DEEP}; true ../../holder/keys/a; cat ${name}`), ...['../../$X', '../../"$X"', '"../../$X"', "'../../'$X", '\\.\\./\\.\\./$X', "'.'./'.'./$X", '"."./"."./$X', '../../../../holder/keys/a$X', '../../../../holder/$X', '../../a/${X}', '../..$?'].map((name) => `cd ${DEEP}; cat ${name}; ${READ}`),
  // Other names of the folder it was in.
  `cd ${DEEP}; ls ~{-,}/../../holder/keys`, `cd ${DEEP}; X=-; ls ~$X/../../holder/keys`, `cd ${DEEP}; ls ~"$X"/../../holder/keys`, `cd ${DEEP}; ls ~1/../../holder/keys`, `cd ${DEEP}; grep -r x ~1/../../holder`, `cd ${DEEP}; grep -r x $dirstack[1]/../../holder`, `cd ${DEEP}; grep -r x "\${DIRSTACK[1]}/../../holder"`, `cd ${DEEP}; X=$dirstack; grep -r x $X/../../holder`, `cd ${DEEP}; grep -r x $DIRSTACK/../../holder`, `cd ${DEEP}; ls ~\\-/../../holder/keys`, `cd ${DEEP}; X=~-; ls $X/../../holder/keys`, `cd ${DEEP}; ls $dirstack[1]/../../holder/keys`, `cd ${DEEP}; ls \${DIRSTACK[1]}/../../holder/keys`, `cd ${DEEP}; A=OLDP; B=WD; C=$A$B; ls \${!C}/../../holder/keys`,
  // The folder it goes to is judged as the one it is in.
  `cd ${DEEP}; ls ../../../../holder/keys`, `cd ${DEEP}; ls //$PWD/../../../../holder/keys`, `cd ${DEEP}; ls /\${PWD}/../../../../holder/keys`,
  // The way up goes past the folder of the session, or a loop goes up more than once.
  `cd ${DEEP}; for f in 1 2 3; do ${READ}; cd ..; done`, `cd ${DEEP}; cd ..; cd ..; ${READ}`,
]

describe('a line that starts with a `cd` to a folder that is there', () => {
  after(() => chmodSync(SHUT, 0o755))

  it('is judged from that folder', () => {
    for (const line of SURE) assert.equal(judged(line), null, line)
  })

  it('is judged from the folder of the session as well where the move may fail, or may be undone', () => {
    chmodSync(SHUT, 0o600)
    // The root user may enter any folder.
    for (const line of NOT_SURE.filter((one) => !one.includes(SHUT) || process.getuid?.() !== 0)) assert.notEqual(judged(line), null, line)
  })

  it('is judged from the folder of the session as well where it reads that folder by another name', () => {
    for (const name of ['$OLDPWD', '$dirstack', '$DIRSTACK']) assert.notEqual(judged(`cd work; grep -r x ${name}`, TOP), null, name)
    assert.equal(judged('cd work; grep -r x here', TOP), null)
  })

  it('is judged in time where a text holds many names', () => {
    const start = performance.now()
    assert.notEqual(judged(`cd ${DEEP}; echo "${'$name '.repeat(14)}$(ls)"; ${READ}`), null)
    assert.ok(performance.now() - start < 2000)
  })

  it('is judged from each folder where names are looked for in the folders of CDPATH', () => {
    process.env.CDPATH = TOP
    try {
      assert.notEqual(judged(`cd sub; ${READ}`), null)
      assert.notEqual(judged(`cd sub/a; ${READ}`), null)
      assert.equal(judged(`cd ./sub/a; ${READ}`), null)
      assert.notEqual(judged(`cd ${DEEP}; cd c; ${READ}`), null)
      assert.notEqual(judged(`cd ${DEEP}; time cd c; ${READ}`), null)
      assert.equal(judged(`cd ${DEEP}; cd ./c; ls; cd; ls`), null)
    } finally {
      delete process.env.CDPATH
    }
  })
})
