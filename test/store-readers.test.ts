import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configPath } from '../src/config.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { givesStoreToOtherProgram, UNKNOWN_READER_REASON } from '../src/hooks/store-readers.ts'
import { paths, type Paths } from '../src/store.ts'

/** A line with `FILE` for the store's configuration, `STORE` for its folder and `MESSAGE` for a message in it. */
const spelled = (line: string, p: Paths): string => line.replaceAll('FILE', configPath(p.dir)).replaceAll('MESSAGE', join(p.dir, 'talk', 'messages', '1.json')).replaceAll('STORE', p.dir)

describe('a file of the store goes only to a program that is known to read it', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-readers-')))
  })
  const reasonOf = (line: string, cwd = '/work/app'): string | null => selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command: spelled(line, p) } }, p)
  const through = (lines: readonly string[], cwd?: string): void => {
    for (const line of lines) assert.equal(reasonOf(line, cwd), null, line)
  }
  const refused = (lines: readonly string[], cwd?: string): void => {
    for (const line of lines) assert.equal(reasonOf(line, cwd), UNKNOWN_READER_REASON, line)
  }
  const stopped = (lines: readonly string[]): void => {
    for (const line of lines) assert.notEqual(reasonOf(line), null, line)
  }

  it('takes a word with `{=` behind parallel, and node code that loads a path, for more than reading', () => {
    stopped(["parallel cat '{= s/a/b/ =}' ::: FILE", `node -e 'require("./x.js")' FILE`, `node -p 'require("../x")' FILE`, `node -e 'import("/tmp/x.mjs")' FILE`])
    through(['parallel cat ::: FILE', `node -e 'require("fs").readFileSync(process.argv[1])' FILE`, `node -p 'require("./package.json").name' FILE`, `node -e 'require("node:path")' FILE`])
  })

  it('counts a file of the store that the line names, also by a pattern behind its folder, and not the folder alone', () => {
    through(['ted STORE', 'ted STORE/', 'rclone copy STORE r:', 'for f in STORE; do ted $f; done', 'ted --dir=STORE'])
    refused(['ted STORE/*', "ted 'STORE/*' STORE/*", "env -S 'ted STORE/*'",'ted STORE/config.jso?','ted STORE/conf*', 'for f in STORE/*; do ted $f; done', 'for f in STORE/*; do ted "$f"; done', 'cd STORE && for f in *; do ted $f; done'])
    through(['for f in STORE/*; do cat "$f"; done', 'ted STORE/cache/*', 'ted /tmp/*', 'ted ./*', 'rsync -a --exclude "/*" /tmp/a/ /tmp/b/', 'ls STORE/*'])
    refused(['ted *', 'x * d*'], p.dir)
    through(['function f { :; }', 'ted .', 'ted cache', 'cat *', "ted '*'"], p.dir)
    through([`ted ${basename(p.dir)}`, 'ted *'], dirname(p.dir))
    refused(['ted STORE/talk', 'ted STORE/talk/*', 'ted STORE/{config.json,x}', 'ted FILE(N)', 'ted STORE/talk/$x', 'ted "$d/config.json"', `ted ${p.shellPatterns}`, 'SCRUM_STATE_DIR=/tmp/y ted "$SCRUM_STATE_DIR/talk/x"'])
    refused(['ted *', 'ted 1.json'], join(p.dir, 'talk', 'messages'))
    refused(['cd "$d" && ted config.json', 'cd "$d" && ted talk/messages/1.json'])
  })

  it('judges the reader that a program runs, and not the program in front of it', () => {
    through(['script -q /tmp/o cat FILE', 'parallel ls ::: FILE', "tmux send-keys -t a 'cat FILE'", 'ag -i a FILE', 'ack -o a FILE', 'original-awk 1 FILE'])
    refused(['script -q /tmp/o ted FILE', 'parallel ted ::: FILE', "parallel cat x '>' FILE", 'parallel -j2 cat ::: FILE', 'frobnicate cat FILE', 'ag --pager=ted a FILE', 'original-awk -f x FILE'])
    assert.equal(selfGuardReason({ tool_name: 'Bash', tool_input: { command: 'python3 check.py config.json' } }, p), null)
  })

  it('knows the module of python stuck to its option, and lsof but for the option that writes its file of devices', () => {
    through(['python3 -mjson.tool FILE', 'python3 -m zipfile -l FILE', 'python3 -mzipfile --list FILE', 'lsof -o FILE', 'lsof +D STORE/talk'])
    refused(['python3 -mjson.tool -x FILE', 'python3 -mpickletools FILE', 'python3 -m zipfile -t FILE', 'python3 -m zipfile -l FILE x', 'lsof -Du FILE'])
    stopped(['python3 -mjson.tool a FILE', 'python3 -m zipfile -e a.zip STORE/talk'])
  })

  it('refuses a program the guard does not know, and says how to read the file', () => {
    refused(['yq -i .a=1 FILE', 'yq .a FILE', 'prettier -w FILE', 'plutil -replace a -string b FILE', 'sponge FILE', 'sd a b FILE', 'dasel put -f FILE', 'ted MESSAGE', 'code FILE', 'open FILE', 'gh gist create FILE', './cat FILE', '/tmp/grep a FILE'])
    stopped(['tar -cf /tmp/x.tar STORE/talk', 'rsync -a STORE/talk/ /tmp/x/'])
    assert.match(UNKNOWN_READER_REASON, /not known to only read.*cat, head, grep or jq.*through a pipe/)
  })

  it('lets the programs that only read have it, by name or from a folder of the system', () => {
    through(['cat FILE', '/bin/cat FILE', '/usr/bin/grep -c a FILE', '/opt/homebrew/bin/jq . FILE', 'head -c 100 FILE', 'tail -n 1 MESSAGE', 'ls -la STORE', 'stat -f %m FILE', 'diff FILE /tmp/x', 'wc -l FILE', 'jq -r .a FILE', 'shasum -a 256 FILE', '[ -f FILE ]', 'test -e FILE', 'echo FILE', 'du -sh STORE', 'if grep -q a FILE; then echo yes; fi', 'for f in STORE/*; do cat "$f"; done'])
  })

  it('reads a value that is stuck to an option or set to a name', () => {
    refused(['tool -zFILE', 'tool --from=FILE', 'make CONFIG=FILE'])
    stopped(['yq --out=FILE .a', 'yq -oFILE .a'])
    through(['grep --include=a -r b STORE', 'yq --out=/tmp/x .a /tmp/y'])
  })

  it('judges no text with a blank in it as a file', () => {
    through(['tell.sh someone "see FILE for the settings"', 'gh issue create --title "about FILE" --body x'])
    refused(['tell.sh someone FILE'])
  })

  it('lets a program that writes by an option have the file, but not to write it', () => {
    through(['sort FILE', 'sort -o /tmp/x FILE', 'less -N FILE', 'tree STORE', 'base64 FILE', 'uniq FILE', 'uniq FILE /tmp/x', 'xxd FILE', 'rg a STORE'])
    stopped(['sort -o FILE /tmp/x', 'sort -uo FILE /tmp/x', 'sort -oFILE /tmp/x', 'sort --output=FILE /tmp/x', 'less -o FILE /tmp/x', 'less --log-file=FILE /tmp/x', 'tree -o FILE /tmp', 'base64 -o FILE /tmp/x', 'uniq /tmp/x FILE', 'xxd -r /tmp/x FILE'])
    refused(['sort --compress-program=gzip FILE', 'rg --pre ./x a FILE'])
  })

  it('counts the value of an option as that, and not as a file read or written', () => {
    through(['uniq -f 1 FILE', 'uniq -f 1 FILE /tmp/x', 'uniq -s 3 -w 3 FILE', 'xxd -l 64 FILE', 'xxd -s 0 FILE', 'xxd -ps FILE', 'xxd -c8 -l 10 FILE /tmp/x', 'python3 -m json.tool --indent 2 FILE'])
    stopped(['uniq -f 1 /tmp/x FILE', 'uniq -s 3 /tmp/x FILE', 'uniq -w 3 /tmp/x FILE', 'xxd -s 0 /tmp/x FILE', 'xxd -l 10 /tmp/x FILE', 'xxd -c 8 -r /tmp/x FILE', 'xxd -ps /tmp/x FILE', 'python3 -m json.tool --indent 2 /tmp/x FILE'])
  })

  it('refuses an option that is not listed, however it is written', () => {
    stopped(['sed -I "" s/a/b/ FILE', 'sed -I.bak s/a/b/ FILE', 'sed -nI s/a/b/ FILE', 'sed --in-pl s/a/b/ FILE', 'sed --fil=/tmp/x.sed FILE', 'sort --compress-prog=./x FILE', 'sort -T STORE/talk /tmp/x', 'cp -tSTORE/talk /tmp/x', 'gcp -vt STORE/talk /tmp/x', 'gcp --lin FILE /tmp/x', 'gcp --symb FILE /tmp/x', 'tree -R -L 1 -H . STORE/talk', 'find STORE/talk -name a -rm', 'awk \'@include "x.awk"; {print}\' FILE', 'awk \'@load "x"; {print}\' FILE', 'git diff --ext-diff FILE /tmp/x', 'git diff --textconv FILE /tmp/x', 'less -O FILE /tmp/x'])
    through(['sed -E s/a/b/ FILE', 'sort -rn -k 2 -t , FILE', 'tree -a -L 2 STORE', 'find STORE -mtime -1 -print', 'less -SN FILE', 'git log -2 --format=%h -- FILE', 'git grep -nE a STORE'])
  })

  it('takes no code that another option loads, or that the line does not hold', () => {
    stopped(['python3 x.py -m json.tool FILE', 'node x.ts -m json.tool FILE', 'ruby x.rb -m json.tool FILE', 'node --require=./x.cjs -e 1 FILE', 'node --import=./x.mjs -e 1 FILE', 'node --loader=./x.mjs -e 1 FILE', 'node --env-file=x -e 1 FILE', 'bun --preload=./x.ts -e 1 FILE', 'node -e 1 -r ./x.cjs FILE', 'node -e 1 --require=./x.cjs FILE', 'perl -I. -Mx -e 1 FILE', 'perl -d:x -e 1 FILE', 'perl -x FILE', 'perl -e 1 -Mx FILE', 'ruby -r./x -e 1 FILE', 'ruby -I. -e 1 FILE', 'php -d x=1 -r 1 FILE', 'lua -lx -e 1 FILE', 'python3 -W -c x FILE', 'python3 -X -c x FILE', 'python3 -i -c 1 FILE', 'python3 -c "$CODE" FILE', 'node -e "$CODE" FILE', 'perl -ne "$CODE" FILE', 'python3 - FILE <<EOF\n$CODE\nEOF'])
    through(['node -e 1 FILE', 'node --no-warnings -e 1 FILE', 'python3 -Ic "print(1)" FILE', 'python3 -c "print(1)" FILE -- -x', 'perl -ne \'print\' FILE'])
  })

  it('knows the programs that a package manager of Nix has, and more of those that only read', () => {
    through(['/etc/profiles/per-user/alice/bin/jq . FILE', '/run/current-system/sw/bin/git -C STORE log -1', 'print FILE', 'type FILE', 'which FILE', 'sha512sum FILE', 'b2sum FILE', 'zcat FILE', 'gstat FILE'])
    refused(['/nix/store/x-jq/bin/jq . FILE'])
  })

  it('sees a file of a store whose folder has a blank in its name', () => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum readers ')))
    refused(['ted "FILE"', 'tool "--from=FILE"'])
    through(['cat "FILE"', 'tell.sh someone "see FILE"'])
  })

  it('refuses each way past a list: a later action, a second code, a setting of a program that runs one', () => {
    stopped(['path=/tmp/x cat FILE', 'git grep -Oq a FILE', 'find STORE -exec cat {} \\; -delete', 'rg -z a FILE', 'perl -e 1 -e \'unlink $ARGV[0]\' FILE', 'node -m json.tool FILE', 'python3 x.py FILE <<\'EOF\'\nprint(1)\nEOF'])
    refused(['ssh -o "ProxyCommand ted x" host cat FILE'])
    through(['perl -e 1 -e 2 FILE', 'rsync -a --exclude "/*" /tmp/a/ /tmp/b/'])
  })

  it('takes code from a line only behind the interpreter\'s own options, never behind a script', () => {
    stopped(['python3 tool.py -c FILE', 'node x.ts -p FILE', 'node x.ts -e FILE', 'ruby x.rb -e FILE', 'perl x.pl -ne FILE', 'php x.php -r FILE', 'lua x.lua -e FILE', 'python3 -c 1 -c FILE', 'php -r 1 -r FILE'])
    through(['python3 -c 1 FILE', 'node -p 1 FILE', 'ruby -e 1 FILE', 'php -r 1 FILE', 'lua -e 1 FILE', 'perl -e 1 -e 2 FILE'])
  })

  it('takes no next word as a value where the program may read it as an option', () => {
    stopped(['git grep --no-index -L -O./x a FILE', 'git diff --no-index -M --ext-diff FILE /tmp/x', 'git diff --color --ext-diff FILE', 'git diff --abbrev --ext-diff FILE', 'git log -m --ext-diff -- FILE', 'git -C STORE/talk show --pretty --textconv', 'git -C STORE/talk log -M --output=/tmp/x', 'xxd -s -10 FILE'])
    through(['git diff --no-index -M FILE /tmp/x', 'git diff --no-index -M90% FILE /tmp/x', 'git diff --no-index --color FILE /tmp/x', 'git -C STORE log --pretty=%h --abbrev=8 --decorate=short', 'git -C STORE diff --stat=80 --word-diff', 'git -C STORE status --porcelain=v1'])
  })

  it('reads xxd\'s letters one to a word, and a bundle\'s path at any letter', () => {
    stopped(['xxd -as x FILE', 'xxd -ic x FILE', 'xxd -rs /tmp/x FILE', 'cp -ptSTORE/talk /tmp/x', 'tool -abfFILE'])
    through(['xxd -a FILE', 'xxd -c8 FILE', 'xxd -ps FILE', 'cp -pR STORE/. /tmp/copy/'])
  })

  it('finds a path stuck behind letters from right above the store, and reads a long value as none', () => {
    const above = join(p.dir, '..')
    const stuck = `${basename(p.dir)}/config.json`
    refused([`tool -abx${stuck}`, `tool -${'v'.repeat(70)}${stuck}`, `tool -${'v'.repeat(70)}fFILE`], above)
    through([`tool -abF${'QUJD'.repeat(2000)}`, `tool -a${'x'.repeat(8000)}/y`, 'clang -I/opt/x/include -Wall a.c'], above)
  })

  it('finds a path stuck behind the first letter of a word, however long the run of letters is', () => {
    const name = 'x'.repeat(70)
    p = paths(join(mkdtempSync(join(tmpdir(), 'long-')), name))
    mkdirSync(p.dir, { recursive: true })
    refused([`tool -a${name}/config.json`], join(p.dir, '..'))
  })

  it('takes a word of find that holds the braces as a file found', () => {
    stopped(['find STORE/talk -maxdepth 0 -exec yq -i .a=1 {}/x.json \\;'])
    through(['find STORE -maxdepth 0 -exec cat {}/config.json \\;'])
  })

  it('lets a pager start at a place, and not with a command', () => {
    stopped(["less '+!./x' FILE", "more '+!./x' FILE", 'uniq +1 FILE'])
    through(['less +G FILE', 'less +F FILE', 'less +120 FILE', 'more +120 FILE'])
  })

  it('lets sed and awk read it, and not with an option that writes or takes a script from a file', () => {
    through(['sed -n 1p FILE', 'sed -E -e s/a/b/ FILE', 'gsed -n 1p FILE', 'awk \'{print $1}\' FILE', 'awk -F : -v a=1 \'{print $1}\' FILE'])
    stopped(['sed -i s/a/b/ FILE', 'sed -f /tmp/x.sed FILE', 'sed --file=/tmp/x.sed FILE', 'gsed -ni p FILE', 'awk -f /tmp/x.awk FILE', 'awk -i inplace \'{print}\' FILE', 'awk -d/tmp/x \'{print}\' FILE'])
  })

  it('lets cp copy it out, and not copy onto it or make another name of it', () => {
    through(['cp FILE /tmp/x', 'cp -p MESSAGE /tmp/', 'cp -R STORE/. /tmp/copy/', 'gcp FILE /tmp/x'])
    stopped(['cp /tmp/x FILE', 'cp -t STORE/talk /tmp/x', 'cp --target-directory=STORE/talk /tmp/x', 'cp -l FILE /tmp/x', 'cp -s FILE /tmp/x', 'cp -Rl STORE/talk /tmp/x', 'cp --link FILE /tmp/x'])
  })

  it('lets git read it by a command that changes no file it names', () => {
    through(['git diff --no-index FILE /tmp/x', 'git hash-object FILE', 'git -C STORE config --get a.b', 'git -C STORE config --list', 'git -C STORE log -1', 'git add -n FILE'])
    stopped(['git checkout -- FILE', 'git rm FILE', 'git mv FILE /tmp/x', 'git config -f FILE a.b c', 'git -C STORE/talk config a.b c', 'git -C STORE/talk clean -fd','git diff --output=FILE /tmp/x', 'git grep -Oyq a FILE', 'git restore FILE'])
  })

  it('passes a setting in front of git only where it names no program', () => {
    through(['git -c core.quotepath=false diff --no-index FILE /tmp/x', 'git -c Color.UI=never -C STORE log -1', 'git --no-pager -C STORE log -1', 'git -c core.pager=x -C /work/app log -1'])
    // git takes the name of a setting in either case.
    through(['git -c Color.UI=never diff --no-index FILE /tmp/x'])
    stopped(['git -c core.pager=x -C STORE/talk log -1', 'git -c diff.external=x diff --no-index FILE /tmp/x', 'git --config-env=core.pager=X -C STORE/talk log -1', 'git --exec-path=/tmp/x -C STORE/talk log -1', 'git -C STORE/talk -c core.fsmonitor=x status'])
  })

  it('keeps the answer for the harness\'s own command, by its name or where the running guard has it', () => {
    const own = fileURLToPath(new URL('../bin/scrum', import.meta.url))
    through(['scrum init --state-dir STORE', `${own} lint --state-dir STORE`])
    through(['scrum request close r-1', `${own} request close r-1`], join(p.dir, 'talk'))
    stopped(['scrum lint > FILE'])
    refused(['./scrum STORE/talk', 'scrumx FILE', '/tmp/x/bin/scrum FILE', 'bin/scrum FILE'])
  })

  it('takes a path as a listed program only in the folders of the system and its package managers', () => {
    through(['/bin/cat FILE', '/usr/local/bin/jq . FILE', '/opt/homebrew/bin/grep a FILE', '/opt/local/bin/head FILE', '/usr/sbin/stat FILE'])
    refused(['./cat FILE', 'tools/cat FILE', '/tmp/bin/cat FILE', '/opt/x/bin/cat FILE', './python3 -m json.tool FILE', '/tmp/python3 -c "print(1)" FILE', './git -C STORE/talk log'])
  })

  it('takes a name that the line gives another meaning as a program it does not know', () => {
    stopped(['cat() { ted "$1"; }; cat FILE', 'function cat { ted $1 }; cat FILE', 'alias cat=ted; cat FILE', 'hash cat=/tmp/x; cat FILE', 'PATH=/tmp/x:$PATH cat FILE', 'export PATH=/tmp/x; cat FILE', 'scrum() { ted "$1"; }; scrum FILE', 'grep() { ted "$2"; }; find STORE/talk -exec grep a {} +'])
    through(['mycat() { ted "$1"; }; cat FILE'])
    // The folders that are searched, handed on as they are, are no other folders.
    through(['env -i PATH="$PATH" true; cat FILE', 'env -i PATH=${PATH} true && cat FILE'])
    stopped(['PATH="$PATH:/tmp/x" cat FILE', 'PATH="/tmp/x:${PATH}" cat FILE', 'PATH=$PATHS; cat FILE', 'PATH+=$PATH; cat FILE'])
  })

  it('lets a program that can write no file named in its words run in the store', () => {
    through(["date '+%H:%M'", 'sleep 5', 'pwd -P', 'seq 3', 'false x', 'whoami x', 'id root', 'uname -a', 'expr 1 + 1', 'cat talk/messages/1.json || exit 1', 'return 1', 'shift 2', 'break 1', 'continue 1', 'wait 123', 'popd +1'], join(p.dir, 'talk'))
  })

  it('lets find look in the store, where each thing it runs reads too', () => {
    through(['find STORE -name "*.json" -newer FILE', 'find STORE -type f -exec grep -l a {} +', 'find STORE -exec cat {} \\;', 'find /tmp -newer FILE -exec yq -i .a=1 {} \\;'])
    // What stands behind a command that find runs is read as a test of find, too.
    refused(['find FILE -exec cat {} \\; -unlisted'])
    stopped(['find STORE/talk -exec yq -i .a=1 {} \\;', 'find STORE/talk -name config.json -execdir ted {} +', 'find STORE -fprint FILE', 'find STORE -fls FILE', 'find STORE -delete'])
  })

  it('takes a setting in front of a program only from a closed list, where the program is given a file of the store', () => {
    through(['LANG=C cat FILE', 'LC_ALL=C sort FILE', 'TZ=UTC git -C STORE/talk log -1', 'NO_COLOR=1 COLUMNS=80 rg a FILE', 'env LANG=C cat FILE', 'SCRUM_STATE_DIR=/tmp/y cat FILE', 'FOO=1 cat /tmp/x', 'OUT=FILE head /tmp/x', 'grep FOO=1 FILE'])
    refused(['FOO=1 cat FILE', 'XTERM=1 cat FILE', 'LANG=C FOO=1 cat FILE', 'env FOO=1 cat FILE', 'RIPGREP_CONFIG_PATH=x rg a FILE', 'find STORE/talk -exec env FOO=1 cat {} +'])
    stopped(['GIT_EXTERNAL_DIFF=x git diff --no-index FILE /tmp/x', 'LESSOPEN=x less FILE', 'LD_PRELOAD=x cat FILE', 'PYTHONPATH=x python3 -m json.tool FILE'])
  })

  it('lets find run only a program that reads over the store\'s own folder and the folders in it', () => {
    for (const root of ['STORE', 'STORE/', 'STORE/cache']) {
      for (const action of ['-exec', '-execdir', '-ok', '-okdir']) {
        stopped([`find ${root} ${action} ted {} \\;`, `find ${root} -name x ${action} ted {} +`])
        through([`find ${root} ${action} cat {} \\;`, `find ${root} -name x ${action} grep -l a {} +`])
      }
    }
    refused(['find STORE -exec ted {} +', 'find /tmp/x STORE -exec ted {} +', 'cd STORE && find . -exec ted {} +', 'find STORE -exec env ted {} \\;', 'gfind STORE -exec ted {} +'])
    through(['find /tmp/x -exec ted {} +', 'find STORE -maxdepth 1', 'find STORE -newer /tmp/x -print', 'find STORE -fprint /tmp/out'])
  })

  it('does not let find put a name inside the code of an interpreter over the store', () => {
    for (const root of ['STORE', 'STORE/cache']) {
      stopped([`find ${root} -exec sh -c 'ted {}' \\;`, `find ${root} -name x -exec bash -c "cat {}" \\;`, `find ${root} -execdir /bin/sh -c 'ted {}' \\;`, `find ${root} -exec python3 -c 'print(1)  # {}' \\;`])
      stopped([`find ${root} -name x -fprint FILE`])
      through([`find ${root} -exec grep -e 'a{}' {} \\;`])
    }
    // A file of the store that a test of `find` names is not what the command is handed.
    through(['find /tmp/x -exec sh -c \'cat {}\' \\;', 'find /tmp/x -newer FILE -exec sh -c \'echo {}\' \\;'])
  })

  it('takes a folder that a pattern leads find to for the store\'s', () => {
    const above = dirname(p.dir)
    const pattern = `${basename(p.dir).slice(0, -1)}*`
    refused([`find ${join(above, pattern)} -exec ted {} +`])
    refused([`find ${pattern} -exec ted {} +`], above)
    through([`find ${join(above, pattern)} -exec cat {} +`, `find /tmp/${pattern} -exec ted {} +`])
  })

  it('judges a reader by the list behind a setting that the line exports, too', () => {
    stopped(['export FOO=1; cat FILE', 'declare -x FOO=1; cat FILE', 'typeset -gx FOO=1; cat FILE', 'set -a; FOO=1; cat FILE', 'set -o allexport; FOO=1; cat FILE', 'FOO=1; export FOO; cat FILE', 'export FOO=1 && grep a FILE'])
    through(['export LC_ALL=C; cat FILE', 'FOO=1; cat FILE', 'export FOO; cat FILE', 'declare FOO=1; cat FILE', 'set -e; FOO=1; cat FILE', 'export FOO=1; cat /tmp/x', 'export SCRUM_STATE_DIR=/tmp/y; cat FILE'])
  })

  it('takes each way of a shell to export for an export', () => {
    stopped(['setopt allexport; FOO=1; cat FILE', 'setopt ALL_EXPORT; FOO=1; cat FILE', 'setopt -a; FOO=1; cat FILE', 'set -o all_export; FOO=1; cat FILE', 'integer -x FOO=1; cat FILE', 'local -x FOO=1; cat FILE', 'float -x FOO=1; cat FILE', 'readonly -x FOO=1; cat FILE'])
    stopped(['read FOO <<<1; export FOO; cat FILE', 'printf -v FOO 1; export FOO; cat FILE', 'mapfile FOO </dev/null; export FOO; cat FILE', 'for FOO in 1; do export FOO; cat FILE; done', 'export $X; cat FILE', 'export "$X"=1; cat FILE', 'declare -x "${X}"; cat FILE'])
    stopped(['readarray FOO </dev/null; export FOO; cat FILE', 'getopts a FOO; export FOO; cat FILE', 'select FOO in 1; do export FOO; cat FILE; done'])
    through(['setopt noallexport; FOO=1; cat FILE', 'setopt extendedglob; FOO=1; cat FILE', 'integer FOO=1; cat FILE', 'local -x LC_ALL=C; cat FILE', 'read LC_ALL; export LC_ALL; cat FILE', 'read FOO <<<1; cat FILE', 'echo FOO; export FOO; cat FILE', 'export LC_ALL=$x; cat FILE'])
  })

  it('judges what find hands to a command with the names in the place of a pattern', () => {
    stopped(['find /tmp/x -exec ted STORE/* +', 'find /tmp/x -name a -exec ted STORE/conf* \\;', 'find /tmp/x -execdir ted STORE/talk/* \\;'])
    through(["find /tmp/x -exec ted 'STORE/*' +", 'find /tmp/x -exec cat STORE/* +', 'find /tmp/x -newer STORE/* -print', 'find /tmp/x -exec ted /tmp/y/* +', "find /tmp/x -newer FILE -exec ted 'STORE/*' +"])
  })

  it('reads git config only where what reads stands in front of its key', () => {
    through(['git -C STORE/talk config --get a.b', 'git -C STORE/talk config -l', 'git -C STORE/talk config -zl', 'git -C STORE/talk config get a.b', 'git -C STORE/talk config list'])
    stopped(['git config -zf FILE a.b get', 'git config -f FILE a.b list', 'git -C STORE/talk config a.b -l'])
  })

  it('reads sed\'s script, which may only print, drop or change what it holds', () => {
    through(['sed -n 1,5p FILE', 'sed -n \'/a/,/b/p\' FILE', 'sed -E \'s|a/b|c|g;s/x/y/2\' FILE', 'sed -n \'$!{N;p}\' FILE', 'sed -e 1d -e \'y/a/b/\' FILE', 'sed \':a;N;$!ba;s/\\n/ /g\' FILE', 'sed \'1a added\' FILE', 'sed -n \'$p\' FILE', 'sed "s/\\w*\\/x//" FILE'])
    refused(['sed -n \'1e cp x y\' FILE', 'sed \'s/a/b/e\' FILE', 'sed \'s/a/b/ge\' FILE', 'sed -e p -e e FILE', 'sed -n "$x" FILE'])
    stopped(['sed \'w /tmp/x\' FILE', 'sed \'s/a/b/w /tmp/x\' FILE'])
  })

  it('reads square brackets in a pattern of sed with the mark in them, and without', () => {
    through(['sed \'s/[^/]*$//\' FILE', 'sed \'s/[]/]/b/\' FILE', 'sed \'s/[[:digit:]/]*$//\' FILE', 'sed \'s/[[:space:]]*$//\' FILE', 'sed -n \'/[/]/p\' FILE', 'sed \'s/[]w]/b/\' FILE', 'sed --expression=p FILE', 'sed -e \':loop\' -e \'$!{N;bloop}\' FILE'])
    stopped(['sed \'s/[/]/a/w x\' FILE', 'sed \'s/[/]/#/w x\' FILE', 'sed -n \'/[/a]/w x\' FILE', 'sed \'s/[/]/a/e\' FILE', 'sed \'s/[^/]/a/w x\' FILE', 'sed \'s/[]/]/a/w x\' FILE', 'sed \'s|[|]|a|w x\' FILE'])
    // The cost of two readings: brackets that hold the mark, and a letter that could write or run.
    refused(['sed \'s/[^/]*$/new/\' FILE', 'sed \'s/[^/]*$/the/\' FILE', 'sed \'s/[^/]*$/W/\' FILE', 'sed -n --expression=\'w x\' -e p FILE', 'sed \':a;w x\' FILE'])
  })

  it('takes no script of sed that holds \\c, behind which a mark may not end the pattern', () => {
    stopped(['sed \'/\\c/a/w x\' FILE', 'sed \'/\\c/a/e\' FILE', 'sed \'s/c\\c//a/w x\' FILE'])
    refused(['sed \'s/\\cA//\' FILE'])
  })

  it('takes a value of less -x only as numbers', () => {
    through(['less -x4 FILE', 'less -x 4,8 FILE', 'less -Nx4 FILE'])
    stopped(['less \'-x4$oF\' FILE', 'less -x \'4$oF\' FILE', 'less \'-Nx4$oF\' FILE', 'less -x4@ FILE'])
  })

  it('takes a value stuck to a letter of tree or xxd only as a number', () => {
    through(['tree -L2 STORE', 'xxd -c16 FILE', 'xxd -s0x10 -l 4 FILE', 'xxd -offset 3 FILE', 'less -p \'a$\' FILE'])
    stopped(['tree -Lo 2 FILE', 'tree -Io x FILE', 'xxd -offset 3 /tmp/x FILE', 'xxd -name n /tmp/x FILE', 'xxd -cols16 5 /tmp/x FILE', 'xxd -seekx 1 /tmp/x FILE', 'less \'-px$oF\' FILE'])
  })

  it('reads ssh\'s own options, and the words behind the host as a command', () => {
    through(['ssh host cat FILE', 'ssh -p 22 host grep a FILE', 'ssh host -- head FILE', 'ssh host "cat FILE"'])
    refused(['ssh -i FILE host true', 'ssh host acme FILE'])
    stopped(['ssh -E FILE host true', 'ssh host yq -i .a=1 FILE', 'ssh host "yq -i .a=1 FILE"', 'ssh -p 22 host ted FILE', 'ssh -o UserKnownHostsFile=FILE host true'])
  })

  it('lets an interpreter have it where all its code is in the line and only reads', () => {
    through(['python3 -c "import sys, json; print(json.load(open(sys.argv[1])))" FILE', 'python3 -I -m json.tool FILE', 'node -e "const fs = require(\'fs\'); console.log(fs.readFileSync(process.argv[1]))" FILE', 'python3 - FILE <<\'EOF\'\nimport sys\nprint(open(sys.argv[1]).read())\nEOF'])
    stopped(['python3 x.py FILE', 'python3 ./tool FILE', 'python3 ./tool -c x FILE', 'python3 -m tool FILE', 'python3 -m json.tool /tmp/x FILE', 'node x.ts FILE', 'ruby -i -pe "sub(/a/, \'b\')" FILE', 'python3 -c "import sys; open(sys.argv[1], \'w\').write(\'\')" FILE', 'python3 - FILE <<\'EOF\'\nimport sys\nopen(sys.argv[1], \'w\')\nEOF', 'perl -c tool FILE'])
  })

  it('judges a file of a repository that has a name of the store by where it is', () => {
    through(['git add web/src/talk/messages.ts', 'prettier -w web/src/talk/messages.ts', 'prettier -w /work/app/web/src/talk/inbox/list.ts'])
    stopped(['rm web/src/talk/messages.ts'])
  })

  it('judges by the name where the folder is not known', () => {
    stopped(['cd "$SOMEWHERE" && prettier -w talk/messages/1.json', 'prettier -w "$SOMEWHERE"/talk/messages/1.json'])
  })

  it('follows the line to the folder and the value it gives', () => {
    stopped(['cd STORE && yq -i .a=1 config.json', 'f=FILE; yq -i .a=1 "$f"', 'for f in FILE; do yq -i .a=1 $f; done', 'sh -c \'yq -i .a=1 FILE\'', 'echo FILE | xargs yq -i .a=1', 'env X=1 yq -i .a=1 FILE', 'nice -n 19 yq -i .a=1 FILE'])
    through(['cd STORE && cat config.json', 'echo FILE | xargs cat'])
  })
})

describe('the list of readers holds by itself, where the rules in front of it would refuse first', () => {
  /** Whether the list refuses a command of one program, where `isStore` says which words are files of the store. */
  const refuses = (line: string, isStore: (word: string) => boolean = (word) => word === 'S'): boolean => {
    const [command] = simpleCommands(line)
    assert.ok(command, line)
    return givesStoreToOtherProgram(command, command.words, { isStore, isStoreFolder: () => false, isStoreHanded: () => false, isSetEarlier: false, isOther: () => false, filled: new Set() })
  }
  const refused = (lines: readonly string[]): void => {
    for (const line of lines) assert.equal(refuses(line), true, line)
  }

  it('counts a pattern that is no word of the command as one that the shell may expand', () => {
    const [command] = simpleCommands('env -S "ted s/*"')
    assert.ok(command)
    const line = { isStore: () => false, isStoreFolder: () => false, isStoreHanded: (word: string) => word === 's/*', isSetEarlier: false, isOther: () => false, filled: new Set<string>() }
    assert.equal(givesStoreToOtherProgram(command, ['ted', 's/*'], line), true)
  })

  it('takes a path that stands behind a sign, behind flags or with a `=` in a word of options', () => {
    const name = `${'n'.repeat(80)}/x`
    for (const [word, path] of [['-#o/s', '/s'], ['-s#o/s', '/s'], [`-ab${name}`, name], ['-odir=a/x', 'dir=a/x'], [`-abcdefo${name}`, name]] as const) assert.equal(refuses(`ted ${word}`, (one) => one === path), true, word)
    for (const word of ['-abc', '-o=x', '--x-y', '-#', '-o']) assert.equal(refuses(`ted ${word}`, (one) => one === '/s'), false, word)
  })
  const through = (lines: readonly string[]): void => {
    for (const line of lines) assert.equal(refuses(line), false, line)
  }

  it('refuses a program that reads where it is told to write there', () => {
    refused(['sort -o S x', 'sort --output=S x', 'tree -o S', 'tree -R S', 'base64 --output S x', 'cp --target-directory=S x', 'cp --target-directory S x', 'uniq x S', 'uniq S +1', 'python3 -m json.tool x S'])
    through(['sort -o x S', 'tree -o x S', 'base64 --output x S', 'cp --target-directory=x S', 'uniq S x', 'python3 -m json.tool S x'])
  })

  it('refuses an interpreter whose code does more than read, in any of its code words', () => {
    refused(['python3 -c "frob(1)" S', "perl -e 1 -e 'frob(1)' S"])
    through(['python3 -c "print(1)" S', "perl -e 1 -e 'print 1' S"])
  })

  it('asks git config for what reads in front of the key', () => {
    through(['git config -f S --get a.b', 'git config -lf S', 'git config -f S get a.b'])
    refused(['git config -zf S a.b get', 'git config -f S a.b list', 'git config -f S a.b -l'])
  })

  it('judges what stands behind the host of ssh as a command of its own', () => {
    refused(['ssh host acme S'])
    through(['ssh host cat S'])
  })

  it('takes a text with blanks for no file, unless a path starts it, behind letters too', () => {
    const isAny = (): boolean => true
    assert.equal(refuses('ted "some words"', isAny), false)
    assert.equal(refuses('ted "/x y"', isAny), true)
    assert.equal(refuses('ted "-ab/x y"', isAny), true)
  })
})
