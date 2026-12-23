import { afterEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { OutOfTime, startJudging, stopJudging } from '../src/hooks/judging-time.ts'
import { linkScan, MOST_ENTRIES_LOOKED_AT, MOST_FOLDERS_LOOKED_AT, MOST_LINKS_LOOKED_AT } from '../src/hooks/link-unclear.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'lu-'))
const p = paths(join(root, 'st'))
const refused = (command: string, cwd: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }) !== null

const file = (path: string): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '')
}

/** Programs of the guard's, and folders with links to them under names of their own. */
const bin = join(root, 'bin')
file(join(bin, 'scrum'))
file(join(bin, 'agency'))
file(join(bin, 'plain'))
const work = join(root, 'work')
mkdirSync(join(work, 'lb'), { recursive: true })
mkdirSync(join(work, 'three'), { recursive: true })
mkdirSync(join(work, 'two'), { recursive: true })
symlinkSync(join(bin, 'scrum'), join(work, 'lb', 'tool'))
symlinkSync(join(bin, 'scrum'), join(work, 'direct'))
symlinkSync(join(bin, 'scrum'), join(work, 'three', 'tool'))
symlinkSync(join(bin, 'agency'), join(work, 'two', 'tool'))
/** A folder `lf` that is a link to a folder two levels down: what `lf/..` is on the disk is not what it is as text. */
mkdirSync(join(work, 'a', 'b'), { recursive: true })
symlinkSync(join(bin, 'scrum'), join(work, 'a', 'tool'))
symlinkSync(join(work, 'a', 'b'), join(work, 'lf'))
/** A folder with files and a link to a program that is not the guard's, and nothing that leads to one. */
const clean = join(root, 'clean')
file(join(clean, 'sub', 'a.txt'))
symlinkSync(join(bin, 'plain'), join(clean, 'sub', 'link'))
/** A folder with nothing in it. */
const empty = join(root, 'empty')
mkdirSync(empty, { recursive: true })
const CALLS = ['runtime serve', 'decide 5']

describe('a program named in a way that cannot be followed, where a link to a guarded program may stand', () => {
  it('is refused where a pattern stands in the folder part', () => {
    for (const word of ['./*/tool', './l[a-z]/tool', './l?/tool', '../*/lb/tool', './*/*']) for (const call of CALLS) {
      assert.equal(refused(`${word} ${call}`, work), true, word)
      assert.equal(refused(`sh ${word} ${call}`, work), true, `sh ${word}`)
    }
  })

  it('is refused where a variable or a substitution decides the name or the folder', () => {
    for (const word of ['$PWD/lb/tool', '"$X/tool"', '$(pwd)/lb/tool', '${HOME}/tool', '`pwd`/direct', './lb/$T', '$P']) for (const call of CALLS) {
      assert.equal(refused(`${word} ${call}`, work), true, word)
      assert.equal(refused(`sh ${word} ${call}`, work), true, `sh ${word}`)
      assert.equal(refused(`cp ${word} out`, work), true, `cp ${word}`)
    }
  })

  it('is refused where a variable decides the folder the shell is in', () => {
    for (const move of ['cd $x', 'cd "$x"', 'cd $(echo lb)', 'pushd $x']) for (const call of CALLS) {
      const line = `x=lb; ${move}; ./tool ${call}`
      assert.equal(refused(line, work), true, line)
    }
  })

  it('is refused where the search path or an option decides the folder', () => {
    for (const call of CALLS) for (const line of [`PATH=lb:$PATH tool ${call}`, `cd lb; PATH=.:$PATH; tool ${call}`, `export PATH=./lb:$PATH; tool ${call}`, `env -C lb ./tool ${call}`, `env --chdir=lb ./tool ${call}`, `sudo -D lb ./tool ${call}`]) assert.equal(refused(line, work), true, line)
  })

  it('is judged in each folder the command may start in, not in the first one that has a link', () => {
    assert.equal(refused('cd three; cd ../two; ./tool decide 5', work), true)
    assert.equal(refused('cd two; cd ../three; ./tool runtime serve', work), true)
    assert.equal(refused('cd three; cd ../two; ./tool status', work), false)
  })

  it('is refused where the line makes a link or a copy with an expansion and runs a file by its path', () => {
    for (const make of ['ln -s "$(cat p)" t', 'cp "$src" t', 'install $S t', 'mv $a t', 'rsync "$s" t', 'tee "$f" <x', 'cp a "$dest"']) for (const run of ['./t decide 5', '../t runtime serve', '/abs/t x']) {
      const line = `${make}; ${run}`
      assert.equal(refused(line, clean), true, line)
      assert.equal(refused(`${make} && ${run}`, clean), true, line)
    }
  })

  it('is refused where a folder holds more than the guard looks at, or has more folders in it', () => {
    const many = join(root, 'many')
    mkdirSync(many, { recursive: true })
    for (let at = 0; at <= MOST_ENTRIES_LOOKED_AT; at += 1) writeFileSync(join(many, `f${at}`), '')
    const wide = join(root, 'wide')
    for (let at = 0; at <= MOST_FOLDERS_LOOKED_AT; at += 1) mkdirSync(join(wide, `d${at}`), { recursive: true })
    const linked = join(root, 'linked')
    mkdirSync(linked, { recursive: true })
    for (let at = 0; at <= MOST_LINKS_LOOKED_AT; at += 1) symlinkSync(join(bin, 'plain'), join(linked, `l${at}`))
    for (const cwd of [many, wide, linked]) {
      assert.equal(refused('$X/$Y status', cwd), true, cwd)
      // One name is a single look in each folder, however much is in it.
      assert.equal(refused('"$X/tool" status', cwd), false, cwd)
      // Without quotes the variable may be more than one word, and the first of them is the program.
      assert.equal(refused('$X/tool status', cwd), true, cwd)
    }
    // A folder with as many entries as the guard looks at, and with no link that leads to a guarded program, is read to the end.
    const full = join(root, 'full')
    mkdirSync(full, { recursive: true })
    for (let at = 0; at < MOST_LINKS_LOOKED_AT; at += 1) symlinkSync(join(bin, 'plain'), join(full, `l${at}`))
    assert.equal(refused('$X/$Y status', full), false)
  })
})

describe('a link that the line leads to in a longer way', () => {
  const allRefused = (lines: readonly string[], cwd: string): void => {
    for (const line of lines) assert.equal(refused(line, cwd), true, line)
  }

  it('is refused in a folder that the line itself writes out, wherever that is', () => {
    const far = join(root, 'far', 'off')
    mkdirSync(far, { recursive: true })
    symlinkSync(join(bin, 'agency'), join(far, 'tool'))
    allRefused([`D=${far}; cd "$D"; ./tool decide 5`, `T=${far}/tool; sh "$T" decide 5`, `${far}/../*/tool decide 5`, `env -C ${far} ./tool decide 5`, `cd ${root}/far/$(echo off); ./tool decide 5`, `P=${far}; PATH="$P:$PATH"; tool decide 5`], clean)
  })

  it('is refused behind the value of an option of a shell, and where the search path is set in another way', () => {
    allRefused(['bash -o errexit ./*/tool decide 5', 'bash --rcfile /dev/null $PWD/two/tool decide 5', 'bash -O extglob ./*/tool decide 5', 'zsh -o extendedglob ./*/tool decide 5'], work)
    allRefused(['path=(two $path); tool decide 5', 'path+=two; tool decide 5', 'read PATH <<< two; tool decide 5', 'printf -v PATH two; tool decide 5', 'for PATH in two; do tool decide 5; done'], work)
    allRefused(['cd two; cd ..; ~-/tool decide 5', '~+/two/tool decide 5', 'find two -name tool -execdir ./tool decide 5 \\;', 'env -P two tool decide 5'], work)
  })

  it('is refused in a folder that a link leads to, and in one of its own that cannot be read', () => {
    const via = join(root, 'via')
    mkdirSync(via, { recursive: true })
    symlinkSync(join(work, 'two'), join(via, 'd'))
    allRefused(['./*/tool decide 5', 'cd $(echo d); ./tool decide 5'], via)
    const shut = join(root, 'shut')
    mkdirSync(join(shut, 'in'), { recursive: true })
    symlinkSync(join(bin, 'agency'), join(shut, 'in', 'tool'))
    chmodSync(join(shut, 'in'), 0o311)
    allRefused(['x=in; cd "$x"; ./tool decide 5', './in/$T decide 5'], shut)
    chmodSync(join(shut, 'in'), 0o755)
  })

  it('is refused where a copy whose source is not shown is run by a shell, by its name, or as a copy of the copy', () => {
    allRefused(['cp "$S" t; sh t decide 5', 'cp "$S" t; . ./t decide 5', 'cp "$S" t; PATH=.:$PATH; t decide 5', 'cp "$S" t; cp t u; ./u decide 5', 'cp "$S" t; cd ./t; ./t decide 5', 'ditto "$S" t; ./t decide 5', 'link "$S" t; ./t decide 5', 'find "$S" -exec cp {} t \\;; ./t decide 5', 'echo "$S" | xargs -I@ cp @ t; ./t decide 5'], clean)
    allRefused(['cp "$S" t; T=t; ./$T decide 5', 'cp "$S" t; ./? decide 5', 'dd if="$S" of=t bs=1k; sh t decide 5', 'cp "$S" t; /usr/bin/find . -name t -exec {} decide 5 \\;', 'cp "$S" t; ./x decide 5'], clean)
  })

  it('is refused where the copy is run in other letters, on a disk that takes them for the same name', { skip: process.platform !== 'darwin' }, () => {
    allRefused(['cp "$S" T1; sh t1 decide 5'], clean)
  })

  it('is refused where an assignment stands in front of the program that runs it', () => {
    allRefused(['f+=x', 'f+=a/b', 'f=1 g+=2', 'a[0]=x', 'a[0]+=x', 'f+=x env', 'a[0]=x command'].map((front) => `cp "$S" t; ${front} ./t decide 5`), clean)
  })

  it('is refused where a program runs the copy, also when a `cd` names it as a folder', () => {
    allRefused(['cp "$S" t; cd ./t; echo decide 5 | xargs ./t', 'cp "$S" t; false && cd ./t; echo decide 5 | xargs -n9 ./t', 'cp "$S" t; echo decide 5 | xargs ./t; pushd ./t', 'cp "$S" t; cd ./t; echo decide 5 | ./t', 'cp "$S" t; cd ./t; ./t', 'cp "$S" t; ./t; pushd ./t'], clean)
  })

  it('is allowed where the line only sets a variable or goes to a folder beside the copy', () => {
    for (const line of ['f=x; f+=a/b; cp "$S" t', 'a[0]=x/y; cp "$S" t', 'cd ./sub && cp "$S" t', 'pushd ./sub; cp "$S" t']) assert.equal(refused(line, clean), false, line)
  })
})

describe('a word that is not what it looks like', () => {
  const STATE = join(root, 'st', 'config.json')
  const allRefused = (lines: readonly string[], cwd: string): void => {
    for (const line of lines) assert.equal(refused(line, cwd), true, line)
  }

  it('is still read where `cd` was given another meaning out of sight', () => {
    allRefused([`. ./fn; cd cp a ${STATE}`, `. ./fn; cd sh -c 'cp a ${STATE}'`, `. ./fn; echo 'cp a ${STATE}' | cd sh`, `alias cd=env; eval "cd tee ${STATE}"`, `. ./fn; pushd sh -c 'cp a ${STATE}'`], clean)
  })

  it('is refused where a program that leads to a guarded one has a path that looks like an assignment', () => {
    const odd = join(root, 'odd')
    for (const folder of ['f+=a', 'a[0]=x']) {
      mkdirSync(join(odd, folder), { recursive: true })
      symlinkSync(join(bin, 'agency'), join(odd, folder, 't'))
    }
    allRefused(["'f+=a/t' decide 5", 'f+\\=a/t decide 5', "'a[0]=x/t' decide 5", "command 'f+=a/t' decide 5", "f=1 'f+=a/t' decide 5"], odd)
    for (const line of ['f+=a/t', 'f+=a/b ls', 'PATH+=:/opt/x/bin ls']) assert.equal(refused(line, odd), false, line)
  })

  it('is not read as a program where more of them stand in front than are looked at', () => {
    assert.equal(isUnreadable(`${'f+=a/b '.repeat(16)}ls`), false)
    assert.equal(isUnreadable(`${'f+=a/b '.repeat(17)}ls`), true)
  })

  it('is not read where reading it again would take longer than a hook has', () => {
    assert.equal(isUnreadable(`${'f+=a/b '.repeat(16)}ls ${'x '.repeat(1000)}`), false)
    for (const line of [`${'f+=a/b '.repeat(16)}ls ${'x '.repeat(200_000)}`, `${'f+=a/b '.repeat(16)}sh -c '${'ls; '.repeat(25_000)}'`, `${'f+=a/b '.repeat(16)}ls; `.repeat(2000)]) {
      const started = Date.now()
      assert.equal(isUnreadable(line), true)
      assert.ok(Date.now() - started < 4000, `${line.length} characters: ${Date.now() - started} ms`)
    }
  })
})

describe('a variable that holds something else than the line shows, and `..` behind a link', () => {
  it('is refused, since what the line shows is one more place to look in and not the only one', () => {
    const turned = join(root, 'turned')
    for (const folder of ['ok', 'two', 'a/b']) mkdirSync(join(turned, folder), { recursive: true })
    for (const folder of ['two', 'a']) symlinkSync(join(bin, 'agency'), join(turned, folder, 'tool'))
    symlinkSync('a/b', join(turned, 'lf'))
    const lines = ['X=ok; X[0]=two; sh $X/tool decide 5', 'X=ok; printf -vX two; sh $X/tool decide 5', 'X=ok; ((X=2)); sh "$X/tool" decide 5', 'REPLY=ok; read <<< two; sh $REPLY/tool decide 5', 'PWD=ok; cd two; sh $PWD/tool decide 5',
      'X="two/tool decide"; $X 5', 'X="two/tool decide 5 "; $X/other', 'X=lf; sh $X/../tool decide 5', 'lf/../tool decide 5', 'sh lf/../tool decide 5']
    for (const line of lines) assert.equal(refused(line, turned), true, line)
  })
})

describe('the time that links take to follow', () => {
  it('is looked at for each of them, so that the line is refused well inside the time of the hook', (t) => {
    const slow = join(root, 'slow')
    mkdirSync(slow, { recursive: true })
    for (let at = 0; at < 100; at += 1) symlinkSync(join(bin, 'plain'), join(slow, `l${at}`))
    let now = 0
    const clock = t.mock.method(performance, 'now', () => (now += 50))
    const judge = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: slow, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false })
    for (const line of ['$X/$Y status', 'foo ./*']) assert.match(judge(line) ?? 'allowed', /in the time a hook has/, line)
    clock.mock.restore()
    for (const line of ['$X/$Y status', 'foo ./*']) assert.equal(judge(line), null, line)
  })
})

describe('the same lines where no link to a guarded program may stand, and ordinary lines', () => {
  it('are allowed', () => {
    for (const line of ['$PWD/sub/a.txt', '"$X/tool" run', './*/a.txt', 'sh $x', 'PATH=sub:$PATH tool', 'cd $x; ./tool run', 'env -C sub ./tool', 'cp "$s" t', 'ln -s "$s" t', 'cp "$s" t; ls', 'cp "$s" t; cd sub']) assert.equal(refused(line, clean), false, line)
  })

  it('are allowed in the folder that has links, where the word is written out or is not run', () => {
    for (const line of ['echo $PWD/lb/tool', 'ls ./*/tool', 'cat "$X/tool"', 'grep x ./*/tool', 'cp a b', 'ls -l', './lb/plain run', 'sh ./lb/nothing', 'cd lb; ls', 'git status']) assert.equal(refused(line, work), false, line)
  })

  it('are allowed where the code is given in the line, where a variable is an argument, and where a program of the system runs beside a copy', () => {
    for (const line of ["python3 -c 'print(\"$5\")'", "sh -c 'echo \"$HOME\"'", 'python3 - "$F" <<< x', 'node -e "$code"', 'cat > "$O/x.sh" <<< y; ./other run']) assert.equal(refused(line, work), false, line)
    for (const line of ['F=a.txt; cp "$F" b; /usr/bin/diff a b', '"$X/../tool" run', 'sub/../sub/link run']) assert.equal(refused(line, clean), false, line)
  })
})

describe('a program that is given as code or as input is not a program named', () => {
  const CLEAN_LINES = ['python3 -c \'print("$X")\'', 'bash -c \'echo $HOME\'', 'sh -ec \'echo "$X" | wc -c\'', 'perl -e \'print $x\'', 'perl -pe \'s/a/$x/\'', 'node -e \'console.log(1)\'', 'python3 -m pytest', 'python3 - "$X" < /dev/null', 'python3 - $A $B < /dev/null']
  it('is not refused for what follows the option that is given code, or the lone dash', () => {
    for (const line of CLEAN_LINES) assert.equal(refused(line, work), false, line)
  })

  it('is still refused where the file that is run is not known', () => {
    for (const interpreter of ['python3', 'sh', 'bash', 'perl', 'node']) for (const file of ['$X/tool', '"$X/tool"', './*/tool']) {
      assert.equal(refused(`${interpreter} ${file} runtime serve`, work), true, `${interpreter} ${file}`)
      assert.equal(refused(`${interpreter} -x ${file}`, work), true, `${interpreter} -x ${file}`)
    }
    assert.equal(refused('x=lb; bash -c "$x/tool runtime serve"', work), true)
    assert.equal(refused('x=lb; sh -ec "$x/tool runtime serve"', work), true)
  })
})

describe('an option means what the program takes it to be', () => {
  it('is refused where the option of a shell or an interpreter leaves the next word the file that is run', () => {
    for (const front of ['bash -e', 'bash -', 'bash --', 'sh -e -', 'sh -eu', 'bash -m', 'zsh -e', 'bash -E', 'bash -o errexit', 'python3 -s', 'python3 -O', 'python3 -E', 'python3 -W ignore', 'perl -s', 'perl -W', 'perl -c', 'perl -I lib', 'node -r ./m.js', 'node --require ./m.js', 'ruby -E utf-8'])
      for (const file of ['"$X/tool"', '$X/tool', './*/tool']) assert.equal(refused(`${front} ${file} runtime serve`, work), true, `${front} ${file}`)
  })
})

describe('a copy that a line makes and runs', () => {
  it('is refused where another program runs it: one that runs its words, code that runs a command, or a program of the system by its path', () => {
    const runs = ['script -q /dev/null ./t decide 5', '/usr/bin/script -q /dev/null ./t decide 5', 'caffeinate -i ./t decide 5', 'arch -arm64 ./t decide 5', `awk 'BEGIN { system("./t decide 5") }'`, `awk 'BEGIN { system("sh t decide 5") }'`, `/usr/bin/awk 'BEGIN { system("sh t decide 5") }'`,
      `perl -e 'exec "sh", "t", "decide", "5"'`, `python3 -c 'import os; os.system("sh t decide 5")'`, `sed -n '1e sh t decide 5' x`, '/usr/bin/open ./t']
    for (const run of runs) assert.equal(refused(`cp "$S" t; ${run}`, clean), true, run)
  })

  it('is refused where a shell is given a file whose name is not shown, or is shown to be the copy', () => {
    for (const run of ['X=t; sh $X decide 5', 'sh $(echo t) decide 5', 'sh ? decide 5', 'bash "$X" decide 5', 'X=./t; bash "$X" decide 5']) assert.equal(refused(`cp "$S" t; ${run}`, clean), true, run)
  })

  it('is not refused where the copy is read, kept or named in a text, or where another file is run', () => {
    const lines = ['cp "$S/a.ts" src/a.ts && git add src/a.ts', 'cp "$S" src/a.ts; diff "$S" src/a.ts', 'cp "$f" ./a.png; ls -l ./a.png', 'cp "$S" t; ls /tmp', 'cp "$S" t; cat docs/test.md', 'cp "$S" src/a.ts; git commit -m "fix: keep src/a.ts"', 'cp "$S" src/a.ts; rm -f ./src/a.ts', 'cp "$S" src/a.ts; bash "$P/run.sh"',
      'H=tools/heavy.sh; cp "$S" src/a.ts; bash "$H"', `cp "$S" a.json; python3 -c 'import json; json.load(open("./a.json"))'`, `cp "$S" a.txt; awk '{print $1}' ./a.txt`, 'cp "$S" src/a.ts; sed -n 1,20p src/a.ts', `cp "$S" t; awk 'BEGIN { system("./tt") }'`, 'cp "$S" t; /usr/bin/grep x ./t']
    for (const line of lines) assert.equal(refused(line, clean), false, line)
  })

  it('is refused by whatever path or name it is run', () => {
    for (const line of ['cp "$S" cd; ./cd decide 5', 'cp "$S" t; /System/Volumes/Data/tmp/t decide 5', 'cp "$S" t; /usr/bin/../../tmp/t decide 5', 'install "$S" t -m 755; sh t decide 5', 'dd if="$S" of=t bs=1k; sh t decide 5', 'cp "$S" t; bash -e t decide 5']) assert.equal(refused(line, clean), true, line)
  })
})

describe('a path with `..` behind a link to a folder is the file that the disk takes it to be', () => {
  it('is refused when that file is a link to a program of the guard', () => {
    for (const line of ['lf/../tool runtime serve', 'sh lf/../tool runtime serve', './lf/../tool runtime serve', 'cp lf/../tool out']) assert.equal(refused(line, work), true, line)
  })

  it('is not refused when it names a plain file, or one that is not there', () => {
    for (const line of ['lf/../plain-file --help', 'cat lf/../nothing', 'sh lf/../nothing']) assert.equal(refused(line, work), false, line)
  })
})

describe('the looking at folders and links stops at the deadline of the guard', () => {
  afterEach(() => {
    stopJudging()
    mock.restoreAll()
  })
  /** The deadline is passed after `checks` looks at it. */
  const passesAfter = (checks: number): void => {
    let looked = -1
    mock.method(performance, 'now', () => {
      looked += 1
      return looked > checks ? 1e9 : 0
    })
    startJudging(1)
  }

  it('before a folder is read', () => {
    passesAfter(0)
    assert.throws(() => linkScan((path) => path, []).mayHold([empty]), OutOfTime)
  })

  it('before a link is followed', () => {
    const followed: string[] = []
    passesAfter(1)
    assert.throws(() => linkScan((path) => (followed.push(path), path), []).mayHold([join(work, 'lb')]), OutOfTime)
    assert.deepEqual(followed, [])
  })
})
