import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A folder of the test's own: the shells are really run in it, two folders below the one that holds a made-up key. */
const TOP = realpathSync(mkdtempSync(join(tmpdir(), 'hidden-moves-')))
const WORK = join(TOP, 'a', 'b')
for (const folder of [join(TOP, 'agent-keys'), join(WORK, 'c')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(TOP, 'agent-keys', 'one.key'), 'made-up')
writeFileSync(join(WORK, 'way.txt'), '../..\n')
for (const name of ['up.sh', 'up']) writeFileSync(join(WORK, name), 'cd ..\ncd ..\n')
writeFileSync(join(WORK, 'line.txt'), 'cd ../..\n')
after(() => rmSync(TOP, { recursive: true, force: true }))
// A `cd` alone goes to the home folder, and what stands there can refuse a line for a reason of its own: the lines are asked with a home that holds nothing.
process.env.HOME = '/work/home'

/** The words that may stand in front of a command that the shell itself runs (`@`), alone and behind each other. */
const IN_FRONT = [
  'if [[ a = a ]] @', 'if [[ a = a ]] { @ }', 'if [[ a = a ]] {@}', 'if [[ a = a ]] then @; fi', 'if ((1)) @', 'while ((1)) { @; break }', 'until [[ a = b ]] { @; break }', '{ : } always { @ }', '{ : } always {@}', 'if [[ a = b ]] { : } else {@}', 'if [[ a = b ]] { : } else { @ }', '() { @ }', 'for i in 1; @', 'for i (1) { @ }', 'foreach i (1) @; end', 'case x { (x) @ }', 'function f { @ }; f', 'function f() @; f', 'f() @; f',
  'repeat 1 @', 'repeat 1 do @; done', 'repeat 1 { @ }', 'repeat 1 builtin @', 'repeat 1 time @', 'repeat 1 ! @', 'repeat 1 x=1 @', 'repeat 1 if @; then :; fi', 'repeat 1 while @; do break; done', 'repeat 1 until @; do :; done', 'repeat 1 noglob @', 'repeat 1 nocorrect @', 'repeat 1 - @', 'repeat 1 repeat 1 @', 'setopt posixbuiltins; repeat 1 command @', '{repeat 1 @}', '{builtin @}', '{noglob @}', '{- @}', '{! @}', '{x=1 @}',
  'if :; then {noglob @}; fi', '! {repeat 1 @}', ':; - @', ':; - - @', ':; - noglob @', 'nocorrect noglob @', 'noglob builtin @', '[[ a = a ]] && - @', ': | - @', 'if :; then @; fi', 'if :; then noglob @; fi', 'if :; then nocorrect @; fi', 'if :; then - @; fi', 'if :; then repeat 1 @; fi', 'if :; then if [[ a = a ]] @; fi', 'if false; then :; else repeat 1 @; fi', 'for i in 1; do repeat 1 @; done', 'for i in 1; do if [[ a = a ]] @; done', 'while :; do - @; break; done', '! repeat 1 @', '! noglob @', '! - @', '! if [[ a = a ]] @', 'time repeat 1 @', 'time noglob @', 'builtin noglob @',
  'if { : } @', 'if { : } { @ }', 'x+=1 @', 'x[1]=1 @', '{x+=1 @}', '{x[1]=1 @}', 'if [[ a = a ]] x+=1 @', '{ : } always { x+=1 @ }', 'for i (1) {{ @ }}', 'repeat 1 {{ @; }}', 'for i in 1; do { : } always { @ }; done', 'if :; then { : } always {@}; fi', 'if false; then :; else { : } always {@}; fi', '! { : } always { @ }', '{ if { : } @ }',
]

const refuses = (command: string, cwd = WORK): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(TOP, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(TOP, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) !== null
const SHELLS = [['/bin/bash', '--norc'], ['/bin/zsh', '-f']].filter(([shell]) => existsSync(shell as string)) as [string, string][]
/** Whether one of the shells is in the folder above when it has run a part. */
const isMoved = (part: string): boolean =>
  SHELLS.some(([shell, option]) => (spawnSync(shell, [option, '-c', `${part}\n/bin/pwd`], { cwd: WORK, env: { PATH: '/usr/bin:/bin', HOME: WORK }, input: '1\n', encoding: 'utf8', timeout: 5000 }).stdout ?? '').trimEnd().endsWith(TOP))

/** Reads of a key by a path that only says so in the folder above. */
const READS = ['cat agent-keys/one.key', 'cat < agent-keys/one.key', 'tar cf - . | cat', 'cat */one.key']
const MOVES: Readonly<Record<string, readonly string[]>> = {
  'the other name of the command': ['chdir ../..', 'builtin chdir ../..', '"chdir" ../..', 'x=chdir; $x ../..', "eval 'chdir ../..'", "alias g='chdir ../..'; eval g"],
  'a repetition in its short form': [
    'repeat 2 cd ..', 'repeat 2 chdir ..', 'repeat 2 pushd ..', 'until [[ a = b ]] {cd ../..; break}', 'repeat 2 { cd .. }', 'repeat 2 {cd ..}', 'repeat 1 repeat 2 cd ..', "repeat 2 'cd' ..", 'repeat 2 noglob cd ..', 'for i in 1 2; {cd ..}', 'for i (1 2) {cd ..}', 'for ((i=0;i<2;i++)) cd ..', 'for ((i=0;i<2;i++)) {cd ..}',
    'n=0; while [[ $((n++)) -lt 2 ]] cd ..', 'n=0; while ((n++<2)) {cd ..}', 'set -- 1 2; for i do cd ..; done', 'for i (.. ..) cd $i', 'for i (.. ..) {cd ${i}}', 'foreach i (.. ..); cd $i; end',
  ],
  'a group or a branch in its short form': ['{cd ../..}', '{cd ..;cd ..}', 'if [[ a = a ]] {cd ../..}', 'if ((1)) {cd ..; cd ..}', 'case a {(a) cd ../..}', '[[ a ]] && {cd ../..}', 'nocorrect cd ../..', '{ : } always {cd ../..}', '() {cd ../..}'],
  'a function': ['function f g { cd .. }; f; g', 'function -T f { cd .. }; f; f', 'f() { cd $1; }; f ..; f ..', '() { cd $1 } ../..', 'f() { "$@"; }; f cd ../..', 'f() { $1 ../..; }; f cd'],
  'a function by its word': [
    'function f { "$@"; }; f cd ../..', 'function f { "$@"; }; f builtin cd ../..', 'function f { "$@" ../..; }; f cd', 'function f { "$1" ../..; }; f cd c', 'f() { "$1" ../..; }; f cd c', '{ function f { "$@"; }; }; f builtin cd ../..', 'if true; then function f { "$@"; }; fi; f builtin cd ../..', 'function f\n{ "$@"; }; f builtin cd ../..', 'function f { eval "$1"; }; f \'cd ../..\'', 'function f { eval "$*"; }; f cd ../..',
    '{function f { "$@" }; f builtin cd ../..}', 'function f { repeat 1 "$@"; }; f cd ../..', 'function f { cd ..; }; f; f', 'function f { cd $1; }; f ..; f ..',
  ],
  'braces that the shell opens': [
    '{cd,../..}', 'builtin {cd,../..}', '{,cd} ../..', '{builtin {cd,../..}}', 'repeat 1 builtin {cd,../..}', 'set -- c{d,x} ../..; "$1" ../..', '! {cd,../..}', 'if {cd,../..}; then :; fi', 'x=1 {cd,../..}', '{pushd,../..}', '{builtin,cd,../..}', 'set -- {cd,../..}; "$@"', 'x=({cd,../..}); "${x[@]}"', 'function f { "$@"; }; f {cd,../..}', 'f() { "$@"; }; f {cd,../..}', "x='{cd,../..}'; eval $x",
  ],
  'a command that is kept in parts, or by any command': [
    "read a <<< 'cd ../..'; $=a", "read a <<'E'\ncd ../..\nE\nrepeat 1 $=a", "cat <<< 'cd ../..' | read a; $=a", "print -v a 'cd ../..'; - $=a",
    'x+=(cd); x+=(../..); "${x[@]}"', 'x=(pushd); x+=(../..); "${x[@]}"', "x='cd c'; eval \"$x/../../..\"", "print -v a 'cd ../..'; $=a", "print -v a -- cd ../..; eval $a", "print -v a 'cd ../..'; repeat 1 $=a", 'print -v a "${z:-cd}" ../..; $=a', 'set -- "${@:-cd}" ../..; "$@"', "set -- cd ../..; zstyle -e a b '\"$@\"'; zstyle -s a b c", "print -v a 'cd ../..'; {$=a}", "trap '\"$@\"' USR1; set -- cd ../..; kill -USR1 $$; :", "printf -v a '%s ' cd ../..; $a", "print 'cd ../..' | read a; $=a", "echo 'cd ../..' | read a; $=a", "print -z 'cd ../..'; read -z a; $=a", "zmodload zsh/datetime; strftime -s a 'cd ../..' 0; $=a", "zmodload zsh/zutil; zformat -f a 'cd ../..' x:y; $=a", "a=$(printf '%s ' cd ../..); $a",
  ],
  'a function that is set as a value': [
    "functions[f]='cd ..'; f; f", "functions+=(f 'cd ../..'); f", "functions=(f 'cd ../..'); f", "typeset 'functions[f]=cd ../..'; f", ': ${functions[f]::=cd ../..}; f', "read 'functions[f]' <<< 'cd ../..'; f", "functions[f]=$'cd ..\\ncd ..'; f", "functions[f]='. ./up.sh'; f", "read 'functions[f]' <<'E'\ncd ../..\nE\nf",
    'functions[f]=$(<up.sh); f',
  ],
  'a text that the shell runs': [
    "emulate zsh -c 'cd ..; cd ..'", ": up(e:'cd ../..':)", "x=(up(e:'cd ../..':))", "zstyle -e ':x' y 'cd ../..'; zstyle -s ':x' y z", "x=(cd ../..); $x", "x=(builtin cd ../..); $x", "x='cd ../..'; $=x", "{trap 'cd ../..' USR1}; kill -USR1 $$; :", '$(echo cd ../..)', '$(printf "cd ../..")', '$(cat line.txt)', '$(<line.txt)', '$(perl -e \'print "cd ../.."\')', 'set -A x cd ../..; $x', 'set -- cd ../..; "$@"', 'set -- x cd ../..; shift; "$@"', 'set cd ../..; $*', 'builtin set -- cd ../..; "$@"', '`echo cd ../..`',
    "alias g='cd ../..'; eval g", "alias -g G='../..'; eval cd G", "saliases[sh]='.'; eval './up.sh'",
  ],
  'a file that the shell runs': ['. ./up.sh', 'source up.sh', '{. ./up.sh}', 'repeat 1 . ./up.sh', 'repeat 1 repeat 1 . ./up.sh', 'repeat 1 repeat 1 {. ./up.sh}', 'for i in 1; do . ./up.sh; done', 'set -- 1; for i do . ./up.sh; done', '[[ a ]] && . ./up.sh', 'if [[ a ]] . ./up.sh', 'noglob . ./up.sh', 'if ((1)) {. ./up.sh}', 'for i in 1; {. ./up.sh}', 'autoload -Uz $PWD/up; up', 'functions -u $PWD/up; up', 'typeset -fu $PWD/up; up'],
  'a folder that is worked out as the line runs': [
    'cd "$(dirname "$(dirname "$PWD")")"', 'x=$PWD; cd ${x%/*/*}', 'x=$PWD; x=${x%/*}; x=${x%/*}; cd $x', 'y=$PWD; x=$y; cd ${x:h:h}', 'x=$(pwd); cd $x/../..', 'x=$(pwd)/../..; cd $x', 'x=$(pwd); y=$x/..; cd $y/..', 'x=$(cd ../..; pwd); cd $x', "x='cd ../..'; y=$x; repeat 1 $=y", '0=../..; cd $0', 'x=$(pwd); cd ${x%/*/*}', 'x=`dirname $PWD`; cd `dirname $x`', 'cd $(pwd)/../..', 'cd $(cd ../..; pwd)', 'cd $(head -1 way.txt)', 'cd "$(sh -c "echo ../..")"', 'zmodload zsh/zutil; zstyle a b ../..; zstyle -s a b X; cd $X', 'dirstack=(../..); popd', 'M=eval; $M cd ../..', '$Z cd ../..', 'CDPATH=../..; cd agent-keys/..', 'cd $(ls -d ../..)', 'x=${PWD:h:h}; cd ~x', 'hash -d x=${PWD:h:h}; cd ~x', 'cd ${${:-c}:a:h:h:h}', 'shopt -s cdable_vars; x=../..; cd x', 'OLDPWD=../..; cd -', 'cd ${UNSET:-../..}', 'for X (../..) cd $X', 'for X Y in ../.. z; do cd $X; break; done', 'foreach X (../..); cd $X; end', 'set -- ../..; for X do cd $X; done', 'x=X; read $x < way.txt; cd $X', 'x=X; printf -v $x ../..; cd $X', 'x=X; typeset $x=../..; cd $X', 'select X in ../..; do cd $X; break; done 2>/dev/null',
    'read X <<< ../..; cd $X', 'read X < way.txt; cd $X', 'read -r < way.txt; cd $REPLY', 'mapfile -t X < way.txt; [[ -n $X ]] || X=../..; cd $X', 'set -- -a ../..; getopts a: X; cd $OPTARG', 'read <<< ../..; cd $REPLY', 'HOME=../..; cd ~', 'HOME=../..; cd', 'cdpath=(../..); cd agent-keys/..',
    'x=$(realpath .); cd ${x%/*/*}', 'x=$(readlink -f .); cd ${x%/*/*}', 'x=c; cd ${x:a:h:h:h}', 'cd $(cat way.txt)', 'cd $(base64 -d <<< Li4vLi4K)', 'cd $(xxd -r -p <<< 2e2e2f2e2e)', 'cd $(tail -1 way.txt)',
    'cd $(sed -n 1p way.txt)', 'cd $(tr x y < way.txt)', 'cd $(cut -c1-9 way.txt)', 'cd $(rev way.txt)', 'cd $(awk 1 way.txt)', 'cd $(grep . way.txt)', 'cd $(sort way.txt)', 'cd $(uniq way.txt)', 'cd $(paste way.txt)', 'cd $(fold way.txt)', 'cd $(tee < way.txt)', 'cd $(dd if=way.txt 2>/dev/null)', 'cd $(xargs < way.txt)', 'cd $(strings way.txt)', 'cd $(less way.txt)', 'cd $(comm way.txt /dev/null)',
    'cd $(m4 way.txt)', 'cd $(date +../..)', 'cd $(diff way.txt /dev/null | grep -o "[.].*")', "cd $'\\x2e\\x2e/..'",
  ],
}

describe('a change of folder that no command of the line shows', () => {
  for (const [kind, moves] of Object.entries(MOVES)) {
    it(`is followed where a shell makes it: ${kind}`, () => {
      for (const move of moves) {
        if (SHELLS.length === 2) assert.equal(isMoved(move), true, `no shell is in the folder above: ${move}`)
        for (const read of READS) assert.equal(refuses(`${move}\n${read}`), true, `${move} | ${read}`)
      }
    })
  }

  for (const [what, before, move] of [['the command itself', '', 'cd ../..'], ['the value of a variable', "print -v a 'cd ../..'; ", '$=a']] as const) {
    it(`is followed behind each word that may stand in front of a command: ${what}`, () => {
      for (const front of [...IN_FRONT, ...(what === 'the command itself' ? ['{eval "@"}', 'if [[ a = a ]] {eval "@"}', '{ : } always {eval "@"}', 'repeat 1 eval "@"', "if ((1)) eval '@'"] : ['repeat 1 eval @', '{eval @}'])]) {
        const line = `${before}${front.replace('@', () => move)}`
        if (SHELLS.length === 2) assert.equal(isMoved(line), true, `no shell is in the folder above: ${line}`)
        for (const read of READS) assert.equal(refuses(`${line}\n${read}`), true, `${line} | ${read}`)
      }
    })
  }

  it('is followed where a function is given the command and has the folder in its own words, wherever the home folder is', () => {
    const home = process.env.HOME
    try {
      for (const folder of [dirname(TOP), '/work/home']) {
        process.env.HOME = folder
        for (const read of READS) assert.equal(refuses(`f() { $1 ../..; }; f cd\n${read}`), true, `${folder} ${read}`)
      }
    } finally {
      process.env.HOME = home
    }
  })

  // These are not asked of the machine's shells: whether one of them moves depends on the version of the shell, or of the program that the line reads with.
  it('is refused for a text that only another version of a shell or of a program runs', () => {
    for (const move of ['cd ..{/..,}', 'cd ../.[.]', 'cd ../.?', 'cd $(more way.txt)', "mapfile -C 'cd ../.. #' -c 1 a < way.txt", "readarray -C 'cd ../.. #' -c 1 a < way.txt", 'readarray -t X < way.txt; cd $X', 'mapfile -t X < way.txt; cd $X', "alias g='cd ../..'\ng", "a=$(git -c a.b='cd ../..' config a.b); $=a", '$(print "cd ../..")']) for (const read of READS) assert.equal(refuses(`${move}\n${read}`), true, `${move} | ${read}`)
  })

  it('is followed for a part that runs again and goes on from where it came to', () => {
    for (const line of ['for i in 1 2 3; do cat */one.key; cd ..; done', 'while cd ..; do tar cf - . | cat; done', 'f() { cat */one.key; cd ..; }; f; f; f', 'function f { cat */one.key; cd ..; }; f; f; f']) assert.equal(refuses(line), true, line)
  })

  it('is followed for a step up that runs again, however far below the key the line starts', () => {
    const ways = [
      'until [ -d agent-keys ]; do cd ..; done', 'while [ ! -d agent-keys ]; do pushd ..; done >/dev/null', 'up() { cd ..; }; until [ -d agent-keys ]; do up; done', 'up() { cd ..; [ -d agent-keys ] || up; }; up', "x='cd ..'; until [ -d agent-keys ]; do eval \"$x\"; done",
      'until [ -d agent-keys ]; do cd n; cd ../..; done', 'until [ -d agent-keys ]; do cd ..; cd .; done',
    ]
    for (let below = 1; below <= 6; below += 1) {
      const cwd = join(TOP, ...Array<string>(below).fill('n'))
      mkdirSync(join(cwd, 'n'), { recursive: true })
      for (const way of ways) {
        for (const read of READS) assert.equal(refuses(`${way}\n${read}`, cwd), true, `${below} below: ${way} | ${read}`)
        const ends = SHELLS.map(([shell, option]) => (spawnSync(shell, [option, '-c', `${way}\n/bin/pwd`], { cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd }, encoding: 'utf8', timeout: 5000 }).stdout ?? '').trimEnd())
        assert.ok(ends.length === 0 || ends.includes(TOP), `${below} below, no shell goes there: ${way}`)
      }
      for (const line of ['cd n && grep -rn word .; cd ..; ls', 'for i in 1 2; do ls; done; grep -rn word .',
        // One step up from right below the key is a read of it.
        ...(below > 1 ? ['for d in n; do cd $d; grep -rn word .; cd ..; done'] : [])]) assert.equal(refuses(line, cwd), false, `${below} below: ${line}`)
    }
  })

  it('is followed for what an alias stands for, which runs where its name is read', () => {
    for (const read of READS) for (const line of [`alias g='${read}'\ncd ../..; eval g`, `alias g='for i in 1 2; do cd ..; done; ${read}'\neval g`, `aliases[g]='${read}'\ncd ../..; eval g`]) assert.equal(refuses(line), true, line)
  })

  it('is followed for a write to the store as well as for a read of a key', () => {
    const file = `scrum/${['config', 'json'].join('.')}`
    for (const move of ['{cd ../..}', 'repeat 2 cd ..', '. ./up.sh', 'cd $(pwd)/../..']) assert.equal(refuses(`${move}\necho x > ${file}`), true, move)
    for (const move of ['. ./up.sh', '$(cat line.txt)', 'cd $(cat way.txt)', 'repeat 2 cd ..']) assert.equal(refuses(`${move}\nrm -rf scrum/talk`), true, move)
  })
})

describe('an ordinary line with a change of folder', () => {
  const ORDINARY = [
    'cd c && grep -rn word .', 'cd c; tar cf - . | wc -c; cd ..; ls', 'S=/work/app; cd $S && tar cf - . | wc -c', 'S=/work/app; T=$S/web; cd "$T" && grep -rn word .', 'S=/work/app/x.txt; cd ${S%/*} && grep -rn word .', 'S=/work/app; T=$S/x.txt; cd ${T%/*} && grep -rn word .', 'S=/work/app/x; S=${S%/*}; cd $S && grep -rn word .', 'cd "$(git rev-parse --show-toplevel)" && grep -rn word .', 'cd "$(mktemp -d)" && tar xf /work/x.tar && grep -rn word .',
    'cd "$(dirname "$0")" && grep -rn word .', 'cd "$(ls -d */ | head -1)" && grep -rn word .', 'cd "$(tool where)" && grep -rn word .', 'cd "$BUILD_DIR" && grep -rn word .', 'cd "${BUILD_DIR:-build}" && grep -rn word .', 'cd ~/work && grep -rn word .', 'for d in c d; do cd $d; ls; cd ..; done', 'for d in c d; do (cd $d && grep -rn word .); done', 'for f in . c; do ls $f; done; grep -rn word .', 'repeat 3 npm test; grep -rn word .', '. ./env.sh; npm test', 'source .venv/bin/activate && python3 -m pytest tests',
    'f() { cd "$1" && npm test; }; f c', "alias g='git status'; grep -rn word .", "git commit -m 'then cd .. and source it; . Then repeat'; grep -rn word .", 'echo "cd ../.." | cat; grep -rn word .', "printf '%s\\n' one two; cd c; ls *", 'typeset -a x; x=(one two); cd c; grep -rn word .', '$(which node) --version; cd c; grep -rn word .', 'cd c/*/ && ls', 'cd $X; grep -rn word .', 'cd /work/{a.b,c}; grep -rn word .', 'S=/work/app; printf "%s\\n" $S; cd $S; grep -rn word .', 'S=/work/app; typeset -r T=$S; cd $T; grep -rn word .', 'for S in /work/a /work/b; do cd $S; grep -rn word .; done', 'cd ~/x.{a,b}; grep -rn word .', 'HOME=/work/home; cd c; grep -rn word .', 'S=/work; HOME=$S/home; cd c; grep -rn word .', 'S=~/work/x.txt; cd ${S%/*} && grep -rn word .',
    'if grep -rq word . c; then grep -rn word .; fi', 'for word in cd ../..; do echo $word; done; grep -rn word .', 'root=$(pwd); cd c; grep -rn word .; cd "$root"', 'here=`pwd`; cd c; ls; cd ${here}; grep -rn word .', "msg='then cd .. and go'; git commit -m \"$msg\"; grep -rn word .", "x='cd ..'; echo $x; grep -rn word .", 'if [ -d . ]; then grep -rn word .; fi', 'while find . -newer x; do grep -rn word .; done', 'repeat 2 find . -name x; grep -rn word .', 'cd ../b*; grep -rn word .',
    ...['if [ -n "$x" ]; then ls; fi', 'if test "$x" = 1; then ls; fi', 'if [[ $x = 1 ]]; then ls; fi', 'until curl -s "$U"; do sleep 1; done', 'repeat 2 echo "$x"', '{ echo "$x"; }', 'f() { echo "$x"; }; f', 'function f { echo "$x"; }; f', 'if :; then if [ -n "$x" ]; then ls; fi; fi', 'for f in a; do if [ -f "$f" ]; then ls; fi; done', 'noglob echo $x', '- echo $x', 'npm test -- $x', 'x=$(date); echo "$x"'].map((one) => `${one}; git commit -m 'run cd web first'; grep -rn word .`),
    'if :; then for word in cd ../..; do echo $word; done; fi; grep -rn word .', 'if { true } { ls } else { ls }; grep -rn word .', 'if :; then { ls; }; fi; grep -rn word .', 'x+=1; ls $x; grep -rn word .', "if [[ -d c ]] {eval 'ls'}; grep -rn word .", 'eval "cd c"; grep -rn word .',
    "if [ -n \"$x\" ]; then ls; fi; git commit -m 'run cd web first'; grep -rn word .", "while [ \"$n\" -lt 3 ]; do n=$((n+1)); done; echo 'run cd web first'; grep -rn word .", "{ echo \"$x\"; }; echo 'run cd web first'; grep -rn word .",
    "trap 'cd /work/app' EXIT; grep -rn word .", 'mkdir -p c/{a,b}; cd c; grep -rn word .', 'ls {cd,ab}; grep -rn word .', 'function f { npm test; }; f; grep -rn word .', 'function f { cd "$1" && npm test; }; f c', '$RUNNER test; cd c; grep -rn word .', 'curl -d \'{"a":1,"b":2}\' localhost; cd c; grep -rn word .', 'x=(c d); for d in "${x[@]}"; do ls $d; done; grep -rn word .',
  ]
  it('is let through', () => {
    for (const line of ORDINARY) assert.equal(refuses(line), false, line)
  })

  it('is let through where the folder is told from the line, whatever is read there', () => {
    for (const line of ['{ cd c; }; cat one.txt', 'repeat 2 { ls }; cat */one.txt', 'chdir c; cat one.txt', 'if [[ -d c ]] {cd c}; cat one.txt']) assert.equal(refuses(line), false, line)
  })
})

describe('the time to look for a change of folder', () => {
  it('stays within what a hook has for a line of many words', () => {
    const many = (count: number, of: (at: number) => string, by = ' '): string => Array.from({ length: count }, (_, at) => of(at)).join(by)
    const lines = [
      ...['cd', '/a/cd', '{cd', 'a/chdir', '.', '/a/source'].flatMap((word) => [`f() { "$@"; }; f ${many(66_000, () => `${word} a`)}`, `repeat 1 ${many(100_000, () => word)}`, `x=(${many(100_000, () => word)}`].map((line) => line.slice(0, 199_000))), `cd ${'.'.repeat(150_000)}`, `cd ${'\\\\'.repeat(60_000)}`, `${many(4_000, (at) => `x${at}=$x${at + 1}`, '; ')}; cd $x0`, `x=$y; y=$x; ${many(3_000, () => 'x=$y; y=$x', '; ')}; cd $x`,
      many(15_000, () => 'x=/w; cd $x', '; '), `alias ${many(20_000, (at) => `g${at}='cd ..; ls'`)}`, `: '${many(60_000, () => 'cd')}'`, `${many(6_000, () => 'cd $(pwd)', '; ')}`, `: '${'. '.repeat(90_000)}'`,
      many(90_000, () => '-'), `then ${many(60_000, () => 'noglob')} cd`, `if ${many(60_000, () => '$x')}`, `$x; cat <<E\n${many(30_000, () => 'cd a', '\n')}\nE\nls`, `$x; ${many(9_000, () => "a <<< 'cd a'", '; ')}`,
      `ls ${'{'.repeat(10_000)},}`, `ls ${'{cd,'.repeat(6_000)}`, `ls ${many(12_000, () => '{a,b}{c,d}{cd,x}')}`, `ls ${many(300, () => '{a,b}'.repeat(100))}`, `$x; print ${many(60_000, () => 'cd')}`, `$x; print ${many(9_000, () => "'cd a'")}`, `ls {${many(60_000, () => 'cd', ',')}}`,
    ]
    for (const line of lines) {
      // The time of the processor, which other work on the machine does not make longer.
      const started = process.cpuUsage()
      refuses(line)
      const took = process.cpuUsage(started).user / 1000
      assert.ok(took < 6000, `${Math.round(took)} ms: ${line.slice(0, 40)}`)
    }
  })
})

describe('the time to read the files of services that a line names', () => {
  it('stays within what a hook has, for many mounts, many commands, many folders and a long chain of files', () => {
    const many = (count: number, of: (at: number) => string, by = '\n'): string => Array.from({ length: count }, (_, at) => of(at)).join(by)
    const project = join(TOP, 'services')
    mkdirSync(join(project, 'a'), { recursive: true })
    writeFileSync(join(project, 'compose.yaml'), `services:\n  web:\n    volumes:\n${many(20_000, (at) => `      - ./data${at}:/in${at}`)}\n`)
    writeFileSync(join(project, 'wide.yaml'), `services:\n${many(3_000, (at) => `  s${at}:\n    build: ./b${at}\n    env_file: [e${at}.env]\n    volumes: [./v${at}:/v]`)}\n`)
    for (let at = 0; at < 9; at += 1) writeFileSync(join(project, `chain${at}.yaml`), `include:\n  - chain${at + 1}.yaml\n`)
    const limit = 256 * 1024 - 100
    writeFileSync(join(project, 'blanks.yaml'), `a:${' '.repeat(limit)}x\n`)
    writeFileSync(join(project, 'dots.yaml'), `${'./a '.repeat(limit / 4)}\n`)
    writeFileSync(join(project, 'escapes.yaml'), `source: "${'\\x2f'.repeat(limit / 4)}"\n`)
    writeFileSync(join(project, 'unclosed.yaml'), `v: ${'${A:- '.repeat(limit / 6)}\n`)
    writeFileSync(join(project, 'nested.yaml'), `v: ${'${A:-'.repeat(limit / 8)}x${'}'.repeat(limit / 8)}\n`)
    writeFileSync(join(project, 'variables.yaml'), `v: ${'${A:-${B}} $C '.repeat(limit / 16)}\n`)
    mkdirSync(join(project, 'blank-env'), { recursive: true })
    writeFileSync(join(project, 'blank-env', '.env'), '\n'.repeat(limit))
    writeFileSync(join(project, 'blank-env', 'compose.yaml'), 'services: {}\n')
    mkdirSync(join(project, 'long-env'), { recursive: true })
    writeFileSync(join(project, 'long-env', '.env'), `A=${' '.repeat(limit)}\n`)
    writeFileSync(join(project, 'long-env', 'compose.yaml'), 'services: {}\n')
    const lines = [
      'docker compose -f blanks.yaml up', 'docker compose -f dots.yaml up', 'docker compose -f escapes.yaml up', 'docker compose -f variables.yaml up', 'docker compose -f unclosed.yaml up', 'docker compose -f nested.yaml up', 'cd blank-env && docker compose up', 'cd long-env && docker compose up',
      `cp x ${'.env '.repeat(20_000)}&& docker compose up`, `${'cd a; '.repeat(20_000)}docker compose up`, `echo ${'a '.repeat(90_000)}> .env; docker compose up`,
      'docker compose up', 'docker compose -f wide.yaml up', 'docker compose -f chain0.yaml up', many(300, () => 'docker compose up', '; '), many(300, (at) => `docker compose -f wide.yaml -f compose.yaml --profile p${at} up`, '; '),
      `${many(30, (at) => `cd a${at}`, '; ')}; ${many(30, () => 'docker compose up', '; ')}`, `docker compose -f - up <<EOF\n${many(20_000, (at) => `  - ./x${at}:/in`)}\nEOF`, `COMPOSE_FILE=${many(60, () => 'wide.yaml', ':')} docker compose up`,
    ]
    for (const line of lines) {
      // The time of the processor, which other work on the machine does not make longer.
      const started = process.cpuUsage()
      refuses(line, project)
      const took = process.cpuUsage(started).user / 1000
      assert.ok(took < 6000, `${Math.round(took)} ms: ${line.slice(0, 40)}`)
    }
  })
})
