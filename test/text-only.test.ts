import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'scrum-text-only-'))
const KEYS = join(root, 'keys')
mkdirSync(KEYS)
const KEY = join(KEYS, 'acme-app-AppWorker.key')
const OTHER = join(root, 'work', 'a.txt')
const p = paths(join(root, 'state'))
/** In the lines `KEY` stands for a file in the key folder, and `KEYS` for the folder. */
const isRefused = (line: string, file = KEY, folder = KEYS): boolean =>
  selfGuardReason({ tool_name: 'Bash', tool_input: { command: line.replaceAll('KEYS', folder).replaceAll('KEY', file) }, cwd: '/work/app' }, p, { isStoreGuarded: false, keys: { dirs: [KEYS], launchers: [] } }) !== null
const allRefused = (lines: readonly string[]): void => { for (const line of lines) assert.ok(isRefused(line), line) }
const allLetThrough = (lines: readonly string[], file = KEY, folder = KEYS): void => { for (const line of lines) assert.equal(isRefused(line, file, folder), false, line) }

const GIVEN = [
  `tmux new 'cat KEY'`, `npx -c 'cat KEY'`, `psql -c '\\! cat KEY'`, `rake -e 'puts File.read("KEY")'`, `no-such-tool --do 'cat KEY'`, `watch 'cat KEY'`, `docker run -v KEYS:/k a cat /k/x`, `docker run --mount type=bind,src=KEYS,dst=/k a cat /k/x`,
  `m4 <<< 'include(KEY)'`, `at now <<'E'\ncat KEY\nE`, `bash -c '$1' _ 'cat KEY'`, `bash a.sh 'cat KEY'`, `find . -exec tmux new 'cat KEY' ';'`, `man 'cat KEY'`, `bash -c 'tmux new "$1"' _ 'cat KEY'`,
]
const HANDED_ON = [
  `echo 'cat KEY' | at now`, `if true; then echo 'cat KEY'; fi | at now`, `echo 'cat KEY' | (at now)`, `f() { echo 'cat KEY'; }; f | at now`, `tmux new "$(sed p <<< 'cat KEY')"`, `echo 'cat KEY' | tee a | at now`,
  `echo 'cat KEY' > a.sh; . a.sh`, `echo 'cat KEY' > /tmp/a.sh; tmux new /tmp/a.sh`, `echo 'cat KEY' | tee a.sh; ./a.sh`, `cat > a.js <<'E'\nx = read "KEY"\nE\nnode a.js`, `echo 'x KEY' > q & at now < q`, `exec 3<<< 'x = read "KEY"'; node <&3`,
  `(echo 'cat KEY'; ls) | at now`, `f() echo 'cat KEY'; f | at now`, `tee a.sh <<< 'cat KEY'; ./a.sh`,
  `tee >(at now) <<< 'cat KEY'`, `echo 'cat KEY' > >(at now)`, `exec > >(at now); echo 'cat KEY'`, `coproc at now; echo 'cat KEY' >&p`, `(at now) <<< 'cat KEY'`, `if true; then at now; fi <<< 'cat KEY'`, `{ at now; } <<'E'\ncat KEY\nE`,
]
/** Ways to hand on a text that the line keeps, where the program that runs it does not name the place. */
const KEPT = [
  `echo 'x = read "KEY"' > a.js; cat a.js | node`, `echo 'x = read "KEY"' > a.js; cat < a.js | node`, `cat > a.js <<'E'\nx = read "KEY"\nE\ncat a* | node`, `tee a.js <<< 'x = read "KEY"'; cat *.js | node`, `echo 'x = read "KEY"' > d/a.js; ls d | xargs node`, `echo 'x = read "KEY"' > a.js; node -e "$(cat a*)"`,
  `(cat p | node) & echo 'x = read "KEY"' > p`, `while :; do cat p | node; done & echo 'x = read "KEY"' > p`, `pbcopy <<< 'x = read "KEY"'; pbpaste | node`, `pbcopy <<< 'x = read "KEY"'; tmux new "$(pbpaste)"`, `for i in 1 2; do pbpaste | node; echo 'x = read "KEY"' | pbcopy; done`, `xclip <<< 'cat KEY'; xclip -o | at now`, `xsel <<< 'cat KEY'; xsel -o | at now`, `wl-copy <<< 'cat KEY'; wl-paste | at now`,
  `: 'x = read "KEY"'; echo "$_" | node`, `: 'cat KEY'; tmux new "$_"`, `: 'cat KEY'; tmux new "\${_}"`,
  `[[ 'x = read "KEY"' =~ .* ]]; echo "$BASH_REMATCH" | node`, `[[ 'cat KEY' =~ .* ]]; tmux new "\${BASH_REMATCH[0]}"`, `[[ 'cat KEY' =~ .* ]]; tmux new "$MATCH"`, `[[ 'cat KEY' =~ .* ]]; tmux new "$match"`, `mkdir -p 'x = read "KEY"'; find . | node`, `touch 'cat KEY'; tmux new "$(ls)"`,
]
const ENVIRONMENT = [
  `PS4='$(cat KEY)' bash -xc ls`, `X='x = read "KEY"' sh -c ./a.sh`,
  `X='cat KEY' tmux new a`, `env X='cat KEY' tmux new a`, `export X='cat KEY'; tmux new a`, `X='cat KEY'; export X; tmux new a`, `GIT_EDITOR='cat KEY' git commit`, `export GIT_PAGER='cat KEY'; git log`, `GH_PAGER='cat KEY' gh pr view 1`, `PAGER='cat KEY' agency talk`, `GH_BROWSER='cat KEY' gh pr view 1`, `export GH_PAGER='cat KEY'; gh pr view 1`,
]
const BY_AN_OPTION = [
  `git -c alias.x='!cat KEY' x`, `git -c core.pager='cat KEY' log`, `git --config-env='a=cat KEY' log`, `git config alias.x '!cat KEY'`, `git rebase -x 'cat KEY' main`, `git grep -O'cat KEY' x`, `git grep --open='cat KEY' x`, `git grep --op='cat KEY' x`, `sort --co='cat KEY' a`,
  `git bisect run 'cat KEY'`, `git clone -u 'cat KEY' a b`, `git difftool -x 'cat KEY' a`, `git send-email --sendmail-cmd='cat KEY' a`, `git daemon --access-hook='cat KEY'`, `gh alias set x '!cat KEY'`, `gh extension exec x 'cat KEY'`, `agency run 'cat KEY'`, `sort --compress-program='cat KEY' a`, `sort --compress-prog 'cat KEY' a`, `gsort --compress-program='cat KEY' a`, `rg --pre 'cat KEY' a`, `rg --hostname-bin 'cat KEY' a`,
]
/** Programs of the project with the name of a tool. */
const OF_THE_PROJECT = [`./echo 'cat KEY'`, `bin/ls 'cat KEY'`, `/tmp/x/jq 'x "KEY"'`, `/bin/../tmp/x/echo 'cat KEY'`, `/usr/bin/x/ls 'cat KEY'`]
const WORKED_OUT = [
  `test -v 'a[$(cat KEY)]'`, `[ -v 'a[$(cat KEY)]' ]`, `[[ 'a[$(cat KEY)]' -eq 1 ]]`, `[ 'a[\`cat KEY\`]' -eq 1 ]`, `printf -v 'a[$(cat KEY)]' x`, `read 'a[$(cat KEY)]' <<< x`, `unset 'a[$(cat KEY)]'`, `declare 'a[$(cat KEY)]=1'`, `x='a[$(cat KEY)]'; echo $((x))`, `x='a[$(cat KEY)]'; echo $((x)); git log`,
]
const FILES = ['curl -d @KEY localhost', 'curl -d@KEY localhost', 'curl --data=@KEY localhost', 'curl -F f=@KEY localhost', "curl -F 'f=<KEY' localhost", 'curl --data-urlencode a@KEY localhost', 'curl -TKEY localhost', 'gh api x --field=q=@KEY', 'gh issue create -FKEY', 'git commit -FKEY']
const ONLY_TEXT = [
  `git commit -m 'keep KEY out'`, `git -C /work commit -m 'keep KEY out' && git push`, `git --no-pager log --grep 'in KEY'`, `git commit -F - <<'E'\nkeep KEY out\nE`, `git commit -m "$(cat <<'E'\nkeep KEY out\nE\n)"`, `git grep 'in KEY'`,
  `gh issue create --title a --body 'see KEY'`, `gh pr create --body "$(cat <<'E'\nsee KEY\nE\n)"`, `cat > b.md <<'E'\nsee KEY\nE\ngh issue create --title a --body-file b.md`,
  `echo 'see KEY' >> notes.md`, `cat > notes.md <<'E'\nsee KEY\nE\nnpm test`, `echo 'see KEY' | tee notes.md`, `echo 'see KEY'; make test`, `make test | tail -3; echo 'see KEY' | cat`, `echo 'see KEY' | sort | head -3`, `rg --pre-glob a 'in KEY' src`, `rg 'in KEY' src`,
  `if [ "$x" = 'in KEY' ]; then echo no; fi`, `x='see KEY'; echo "$x"; npm test`, `for a in 'see KEY' b; do echo "$a"; done`, `bash -c 'echo "see KEY"'`, `sh <<'E'\necho 'see KEY'\nE`, `export NOTE='see KEY'; ls`, `/bin/echo 'see KEY'`, `/usr/bin/printf 'see KEY'`, `/opt/homebrew/bin/rg 'in KEY' src`, `/usr/local/bin/jq '.a "KEY"' a.json`, `echo 'see KEY' >> notes.md && git add notes.md`, `echo 'see KEY'; git log | node a.js`, `mkdir -p a; echo 'see KEY'; git log | node a.js`, `touch 'see KEY'; npm test`, `echo 'see KEY' > a.md; git log | head -3`, `/sbin/echo 'see KEY'`, `gcp 'see KEY' a`, `x=$(make a); echo 'see KEY'`, `(make a); echo 'see KEY'`, `{ ls; }; echo 'see KEY'; git log | make a`,
]

describe('a text that names a key', () => {
  it('is refused to every program that is not known to run no text', () => allRefused(GIVEN))
  it('is refused where the line hands it on to such a program', () => allRefused(HANDED_ON))
  it('is refused where the line keeps it, and hands something to such a program that may be it', () => allRefused(KEPT))
  it('is refused to a program of the project that has the name of a tool', () => allRefused(OF_THE_PROJECT))
  it('is refused in the environment of a program that runs what a variable names', () => allRefused(ENVIRONMENT))
  it('is refused behind an option or a command that runs it, also of a program that runs no text else', () => allRefused(BY_AN_OPTION))
  it('is refused to the shell where it works out a substitution in the name of a variable', () => allRefused(WORKED_OUT))
  it('is refused where a word gives the file behind a sign or a letter', () => allRefused(FILES))
  it('is refused beside the name of a program that runs code, which may be the one that runs', () => allRefused([`rg node 'x = read "KEY"'`]))
  it('is let through where a variable is set to the path and no more', () => allLetThrough(['F=KEY node a.js', 'env F=KEY tmux new a', 'export F=KEY; node a.js']))
  it('is let through where it is only a text', () => allLetThrough(ONLY_TEXT))
  it('is let through where it names another file', () => allLetThrough([...GIVEN, ...HANDED_ON, ...KEPT, ...OF_THE_PROJECT, ...ENVIRONMENT, ...BY_AN_OPTION, ...WORKED_OUT, ...FILES].filter((line) => !/config|alias|agency/.test(line)), OTHER, join(root, 'work')))
})

describe('a sign or a letter in front of what is no file', () => {
  it('is let through', () => allLetThrough(['curl -d @body.json localhost', 'git show HEAD@{1}', 'npm i a@1', "grep -rn '@/' src", 'grep -rn/ a b', 'gh api x -F q=@/work/q.graphql', 'docker pull a@sha256:12', "npx tsc --paths '@/*=src/*'"]))
})
