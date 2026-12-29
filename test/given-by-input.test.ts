import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { wordsOfInput } from '../src/hooks/given-by-input.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/up'
const isRefused = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: `${TOP}/a/b`, tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

const KEY = '../../agent-keys/one.key'
const STORE = '../../scrum/config.json'
/** A path as a text that `xargs` reads as that path. */
const SPELLED: readonly ((path: string) => string)[] = [(path) => path, (path) => `"${path}"`, (path) => `'${path}'`, (path) => path.replace('/', '\\/'), (path) => path.replace(/(\w)(\w+)\//, '$1"$2"/'), (path) => path.replace(/(\w)(\w+)\//, "$1'$2'/"), (path) => path.replace(/(\w+)\//, '\\$1/')]
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`

describe('the words that xargs makes of its input', () => {
  it('are the ones that it gives to a command', () => {
    for (const text of ['a b', ' a\tb \n c\n', '"a b" c', "'a b'c", 'a\\ b', 'a\\\\b', '"a\\b"', "'a\"b'", '"a\'b"', 'a\\"b', "\\'", 'a"b"\'c\'\\d', 'a\\\nb', '']) {
      const run = spawnSync('xargs', ['printf', '<%s>'], { input: text, encoding: 'utf8' })
      assert.equal(run.stdout.replace(/^<>$/, ''), wordsOfInput(text).map((word) => `<${word}>`).join(''), JSON.stringify(text))
    }
  })

  it('are read up to the end where a quote is not closed', () => {
    assert.deepEqual(wordsOfInput('a "b c'), ['a', 'b c'])
    assert.deepEqual(wordsOfInput("a 'b c"), ['a', 'b c'])
    assert.deepEqual(wordsOfInput('a\\'), ['a'])
  })
})

/** Ways to put a text (`@`) on the input of a command (`#`). */
const FEEDS: readonly string[] = [
  'echo @ | #', "printf '%s\\n' @ | #", "printf '%s\\n' x @ y | #", '# <<< @', 'cat <<< @ | #', 'echo @ | cat | #', 'echo @ | sort | #', 'echo @ | tee out.txt | #', "echo @ | sed 's/x/y/' | #", '(echo @; echo b) | #', '{ echo b; echo @; } | #', 'for f in 1 2; do echo @; done | #', 'if true; then echo @; fi | #', 'echo @ | (#)', 'echo @ | { #; }', 'echo @ | (cat | #)', 'echo @ |\n #', 'echo @ |& #', 'true && echo @ | # && true',
  '{ echo @; } | nl | #', '(echo b; echo @) | nl | #', '(echo @) 2>&1 | nl | #', '(echo @) 2> x.txt | nl | #', 'while true; do echo @; done | nl | #', 'if true; then echo @; fi | nl | #', '(cat | #) <<< @', '{ cat | #; } <<< @', '(sort -u | #) <<< @', '(tee x.txt | #) <<< @', '(tr a b | #) <<< @', "(sed 's/x/y/' | #) <<< @", '(grep x | #) <<< @', 'ls | # <<< @', 'echo @ | (ls; #)',
  '# < <(echo @)', 'echo @ > list.txt; # < list.txt', 'echo @ | tee >(#)', 'echo @ $(date) | #', 'x=$(echo @ | #)', 'f() { echo @; }; f | #', '(#) <<< @', 'x=@; echo "$x" | #', 'x=@; # <<< "$x"', '# <<< "$(echo @)"', 'echo @ | sudo #', 'echo @ | time #',
]

describe('a command that xargs runs', () => {
  it('is judged with the words of its input, however they are spelled and wherever they come from', () => {
    for (const feed of FEEDS) for (const spell of SPELLED) for (const [run, path] of [['xargs cat', KEY], ['xargs rm -f', STORE]] as const) {
      const line = feed.replace('@', () => quoted(spell(path))).replace('#', () => run)
      assert.equal(isRefused(line), true, line)
    }
    for (const spell of SPELLED) for (const [run, path] of [['xargs cat', KEY], ['xargs rm -f', STORE]] as const) for (const line of [`${run} <<E\nx\n${spell(path)}\nE`, `cat <<'E' | ${run}\n${spell(path)}\nE`]) assert.equal(isRefused(line), true, line)
  })

  it('is judged with them for each option of xargs', () => {
    for (const run of ['xargs -0 rm', 'xargs -n1 rm', 'xargs -n 1 -P2 rm', 'xargs -t rm -f', 'xargs -r rm --', 'xargs -- rm', '/usr/bin/xargs rm', 'xargs env rm', 'xargs -L1 mv -t x', 'xargs truncate -s0', 'xargs sed -i s/a/b/', 'xargs -I{} rm {}', 'xargs -I % rm -f %', 'xargs -i rm {}', 'xargs --replace=X rm X', 'xargs -J% rm % x.txt', 'xargs -n1 cp a.txt', 'xargs -n1 zip', 'xargs -I{} cp a.txt {}', 'xargs sort a.txt -o', 'xargs tee']) for (const spell of SPELLED.slice(0, 4)) assert.equal(isRefused(`printf '%s\\n' a.txt ${quoted(spell(STORE))} b.txt | ${run}`), true, `${run} ${spell(STORE)}`)
    for (const line of [`printf '%s\\0' a.txt ${STORE} b.txt | xargs -0 rm`, `printf 'a.txt\\0${STORE}\\0' | xargs -0 rm`, `printf 'a.txt\\x00${STORE}\\x00b.txt' | xargs -0 rm`, `echo 'a.txt,${STORE},b.txt' | xargs -d, rm`, `echo 'a.txt:${STORE}' | xargs -d : rm`, `echo 'axtx${STORE}x' | xargs --delimiter=x rm`, `echo a.txt ${STORE} | xargs cp`, `printf '%s\\n' ${STORE} b.txt | xargs -n1 cp a.txt`, `echo of=${STORE} | xargs dd if=a.txt`, `echo -o ${STORE} | xargs sort a.txt`]) assert.equal(isRefused(line), true, line)
  })

  it('is judged with a path that has a blank in it', () => {
    const top = '/made-up/a b'
    for (const line of [`echo '${top}/scrum/config.json' | xargs -I{} rm {}`, `echo '  ${top}/scrum/config.json' | xargs -I{} rm {}`, `echo '/made-up/"a" b/scrum/config.json' | xargs -I{} rm {}`, `echo '/made-up/a\\ b/scrum/config.json' | xargs rm`, `printf '%s\\0' x '${top}/scrum/config.json' | xargs -0 rm`, `echo '"${top}/scrum"/config.json' | xargs rm`]) {
      assert.notEqual(selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: line } }, paths(`${top}/scrum`)), null, line)
    }
    // Between NULs a quote is a part of the name.
    for (const line of [`printf '%s\\0' x "/made-up/bob's  a/scrum/config.json" | xargs -0 rm`]) {
      assert.notEqual(selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: line } }, paths("/made-up/bob's  a/scrum")), null, line)
    }
  })

  it('is judged with a part of a path in the place of its mark', () => {
    for (const line of [`echo '"scrum"' | xargs -I{} rm ../../{}/config.json`, `xargs -I{} rm ../../scrum/{} <<< '"config".json'`, `echo 'con"fig"' | xargs -I% rm ../../scrum/%.json`, `echo '"agent"-keys' | xargs -I{} cat ../../{}/one.key`, `echo '"one".key' | (cd ../../agent-keys; xargs -I{} cat ./{})`]) assert.equal(isRefused(line), true, line)
  })

  it('is judged with the names of files that a command of its pipe prints', () => {
    for (const line of ['ls ../../scrum/config.json | xargs rm', 'find ../../scrum -name "*.json" | xargs rm', 'find -L ../../scrum -type f -print0 | xargs -0 rm', `grep -l x ${STORE} | xargs sed -i s/a/b/`, `grep -L x ${STORE} | xargs rm`, `grep -lex ${STORE} | xargs rm`, `grep --files-with-matches x ${STORE} | xargs rm`, `find -H ../../scrum ! -name x | xargs rm`, 'ls ../../scr*/config.json | xargs rm', `realpath ${STORE} | xargs rm`, 'dirname ../../scrum/config.json | xargs rm -r']) assert.equal(isRefused(line), true, line)
  })

  it('is judged with them as the code or the search that it runs', () => {
    for (const line of ['echo ../.. | xargs grep -r x', 'echo -r x ../.. | xargs grep', `echo '${STORE}' | xargs sh -c 'rm "$1"' _`, `echo '"../../scrum"/config.json' | xargs sh -c 'rm "$@"' _`, `printf '%s\\n' a.txt '"../../scrum"/config.json' | xargs -n1 sh -c 'rm "$1"' _`]) assert.equal(isRefused(line), true, line)
  })

  it('goes through where the words are files of the project, or do not reach it', () => {
    for (const line of [
      'echo a.txt | xargs rm', "find . -name '*.log' | xargs rm", 'find . -type f -print0 | xargs -0 grep -n x', 'git ls-files | xargs grep -n x', 'git ls-files | xargs sed -i s/a/b/', 'grep -rl x src | xargs sed -i s/a/b/', "grep -rl 'config.json' src | xargs sed -i s/a/b/", 'seq 1 4 | xargs -P4 -I{} curl -s localhost/{}', 'ls | xargs -n1 basename', 'cat files.txt | xargs rm', 'xargs rm < files.txt', 'echo "$files" | xargs rm', 'echo $x | xargs -I{} cp {} out/',
      "echo '== ../.. b =='; git ls-files | xargs grep -rn x", `echo 'see ${STORE}'; git ls-files | xargs rm`, `cat ${STORE}; ls | xargs rm`, `grep -c x ${STORE} | xargs mkdir`, `jq -r .x ${STORE} | xargs touch`, `cat ${STORE} | jq -r .x | xargs mkdir -p`, `echo ${STORE} | xargs cat`, `echo ${STORE} | xargs ls -l`, `echo ${STORE} | xargs`, `echo rm ${STORE} | xargs`, `grep x ${STORE} | xargs touch`, `grep -rl ${STORE} src | xargs sed -i s/a/b/`, `echo '../.. x' || git ls-files | xargs grep -rn x`, "echo '== ../.. =='; git ls-files | xargs grep -rn $(cat word.txt)", "echo '== ../.. =='; cat files.txt | xargs grep -rn x", "echo '== ../.. =='; sed -n 1p files.txt | xargs grep -rn x", "echo '== ../.. =='; cat <<< x | xargs grep -rn y", "echo '== ../.. =='; cat <<E | xargs grep -rn y\nx\nE", '(cd c; echo "== ../.. =="); git ls-files | xargs grep -rn x', `echo '../.. b' | cat; git ls-files | sort | xargs grep -rn x`, 'for f in a b; do echo "../.. $f"; git ls-files $f | xargs grep -rn x; done',
      "git log --format=%h -3 | xargs -n1 git show --stat", "printf '%s\\n' a b | xargs -I{} sh -c 'echo x'", 'xargs --help', "echo xargs; echo 'a \"b' | xargs echo",
    ]) assert.equal(isRefused(line), false, line)
  })

  it('is judged in time, however long the input is', () => {
    const start = performance.now()
    for (const line of [`echo ${'a '.repeat(60_000)}| xargs rm`, `echo '${'"a" '.repeat(40_000)}' | xargs rm`, `echo '${'"'.repeat(100_000)}' | xargs rm`, `echo '${'\\'.repeat(100_000)}' | xargs rm`, `echo ${'a '.repeat(5_000)}| xargs -n1 cp x`, `echo ${'a '.repeat(5_000)}| xargs -I{} rm {} {}`, 'echo a | xargs rm; '.repeat(4_000), `${'echo a | '.repeat(5_000)}xargs rm`, `(xargs rm); ${'echo a; (xargs rm); '.repeat(1_000)}`, `xargs rm ${'x '.repeat(50_000)}<<< '${'b '.repeat(20_000)}'`]) isRefused(line)
    assert.ok(performance.now() - start < 40_000)
  })
})
