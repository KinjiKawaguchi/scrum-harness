import { afterEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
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
    for (const cwd of [many, wide, linked]) assert.equal(refused('$X/tool status', cwd), true, cwd)
    // A folder with as many entries as the guard looks at, and with no link that leads to a guarded program, is read to the end.
    const full = join(root, 'full')
    mkdirSync(full, { recursive: true })
    for (let at = 0; at < MOST_LINKS_LOOKED_AT; at += 1) symlinkSync(join(bin, 'plain'), join(full, `l${at}`))
    assert.equal(refused('$X/tool status', full), false)
  })
})

describe('the same lines where no link to a guarded program may stand, and ordinary lines', () => {
  it('are allowed', () => {
    for (const line of ['$PWD/sub/a.txt', '"$X/tool" run', './*/a.txt', 'sh $x', 'PATH=sub:$PATH tool', 'cd $x; ./tool run', 'env -C sub ./tool', 'cp "$s" t', 'ln -s "$s" t', 'cp "$s" t; ls', 'cp "$s" t; cd sub']) assert.equal(refused(line, clean), false, line)
  })

  it('are allowed in the folder that has links, where the word is written out or is not run', () => {
    for (const line of ['echo $PWD/lb/tool', 'ls ./*/tool', 'cat "$X/tool"', 'grep x ./*/tool', 'cp a b', 'ls -l', './lb/plain run', 'sh ./lb/nothing', 'cd lb; ls', 'git status']) assert.equal(refused(line, work), false, line)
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
