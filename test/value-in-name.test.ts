import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { byAction, byFolder, byHome, byKnownValue, byLinkAndPattern, byNested, byPlace, byQuote, byWayThere, EVERY_DAY, inWord, nearby, THROUGH_A_SHELL, type Row } from './value-in-name-lines.ts'

const TOP = realpathSync(mkdtempSync(join(tmpdir(), 'value-in-name-')))
/** An empty home folder: what lies in the one of the machine would decide the lines with a pattern in it. */
process.env['HOME'] = realpathSync(mkdtempSync(join(tmpdir(), 'value-in-name-home-')))
const HERE = join(TOP, 'work', 'here')
const HOLDER = join(TOP, 'holder')
const KEYS = join(HOLDER, 'keys')
const STORE = join(TOP, 'store', 'scrum')
const PROJECT = join(HERE, 'src')
/** A folder of keys in the home folder. It is only a name: nothing is made or read there. */
const IN_HOME = 'made-up-folder/keys'
for (const folder of [KEYS, STORE, join(PROJECT, 'keys'), join(HOLDER, 'other')]) mkdirSync(folder, { recursive: true })
symlinkSync(KEYS, join(HERE, 'link'))

const isRefused = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: HERE, tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS, join(homedir(), IN_HOME)], launchers: [] }, refusesUnknownTargets: false }) !== null

/** Every line that is wrong at once, so that a run says how far the code is. */
const areRefused = (rows: readonly Row[]): void => {
  assert.deepEqual(rows.filter(({ plain }) => !isRefused(plain)).map(({ plain }) => plain), [], 'refused without a value')
  assert.deepEqual(rows.filter(({ line }) => !isRefused(line)).map(({ kind, line }) => `${kind}: ${line}`), [], 'refused with one')
}
const goThrough = (lines: readonly string[]): void => assert.deepEqual(lines.filter(isRefused), [])
const linesOf = (rows: readonly Row[]): readonly string[] => rows.map(({ line }) => line)

describe('a name of a key file with a value in it', () => {
  it('is judged as that file, wherever the value stands and however it is written', () => areRefused(byPlace(KEYS)))
  it('is judged so where the value has a part of its own', () => areRefused(byNested({ KEYS, HOLDER, STORE, PROJECT })))
  it('is judged so in each way of quoting', () => areRefused(byQuote(KEYS)))
  it('is judged so whatever the line does with the file', () => areRefused([...byAction(KEYS), ...byAction(KEYS, undefined, THROUGH_A_SHELL)]))
  it('is judged so from the folder of the session, and behind a move', () => areRefused(byWayThere('../../holder/keys', HOLDER, 'keys')))
  it('is judged so where an option or a loop moves the command, or where the folder is not known', () => {
    const lines: readonly ((value: string) => string)[] = [
      (value) => `env -C ${KEYS}${value} cat a-1.key`,
      (value) => `sudo -D ${KEYS}${value} cat a-1.key`,
      (value) => `pushd ${KEYS}${value}; cat a-1.key`,
      (value) => `for a in b; do cd ../../holder${value}; cat keys/a-1.key; done`,
      (value) => `for a in b; do cat a-1.key; cd ${KEYS}${value}; done`,
      (value) => `cd "$D"; cat holder/keys/a-1.key${value}`,
      (value) => `cd "$D"; cat keys${value}/a-1.key`,
      (value) => `cd "$D"; grep -r x holder${value}/keys`,
      (value) => `cd "$D"; cat other/${value}"keys"/a-1.key`,
      (value) => `cd "$D"; grep -r x ${basename(TOP)}/holder${value}`,
    ]
    areRefused(['$X', '${X}', '$(true)'].flatMap((value) => lines.map((line) => ({ kind: 'moved', line: line(value), plain: line('') }))))
  })
  it('is judged so behind a value that may be a folder with a way back out of it', () => {
    const lines = ['chmod -R 0 ~/W/..', 'mv ~/W/.. b', 'tar -C /W/.. -xf b', 'mv W/../../../holder b', 'chmod -R 0 W/../../../holder', 'mv src/W/../../../../holder b', 'mv W/../../../store b', 'tar -C W/../../.. -xf b', 'tar -C W/../../../store -xf b', 'unzip b -d W/../../../store', 'cat ../../holder/W/../keys/a-1.key', 'cat W/../../../holder/keys/a-1.key', 'cat ../../holder/W/../keysW/a-1.key', 'mv W/../../../holderW b', 'cat W/../../../holder/W/keys/a-1.key', 'cd W/../../../holder; cat keys/a-1.key', 'grep -r x ../../holder/W/..']
    for (const line of lines) for (const value of ['$X', '"${X}"', '$(true)']) assert.ok(isRefused(inWord(line, value)), inWord(line, value))
  })
  it('is judged so where the folder of the line is not known, and the name begins with the value', () => {
    for (const value of ['$X', '"${X}"', '$(true)']) assert.ok(isRefused(`cd $Z; cat ${value}/keys/a-1.key`), value)
  })
  it('is judged so where the folder of the line is not known, also for a value that is a number, a default or a part of another', () => {
    for (const value of ['$?', '$$', '$X[1]', '${X:-b}']) assert.ok(isRefused(`cd "$D"; cat other/keys${value}/a-1.key`), value)
  })
  it('is judged so where a folder is given by a pattern', () => {
    for (const value of ['$X', '"${X}"', '$(true)']) for (const line of ['env -C ../../hold*W cat keys/a-1.key', 'cd ../../h*/k*W; cat a-1.key', 'cd ../../holder/k*/W; cat a-1.key']) assert.ok(isRefused(inWord(line, value)), inWord(line, value))
  })
  it('is judged so where the name has a space', () => {
    for (const value of ['$X', '"${X}"', '$(true)']) for (const line of [`cat ${KEYS}/a\\ b${value}`, `cat ${HOLDER}/${value}"/../keys/a b"`, `cat ${KEYS}/${value}" *"`]) assert.ok(isRefused(line), line)
  })
  it('is judged so behind the home folder', () => areRefused(byHome(IN_HOME)))
  it('is judged so behind a link and with a pattern', () => areRefused(byLinkAndPattern({ KEYS, HOLDER, STORE, PROJECT }, 'link')))
  it('is judged so where the line sets the value or takes it away', () => areRefused(byKnownValue(KEYS)))
})

describe('a name of a folder with a value behind it', () => {
  it('is judged as the folder of the keys', () => areRefused(byFolder(KEYS)))
  it('is judged as the folder that holds it, for what goes through a whole folder', () => areRefused(byFolder(HOLDER)))
  it('is judged as the folder that holds what is kept, for what changes a whole folder or unpacks into it', () => {
    const above = join(TOP, 'store')
    // Each line is written around its value: a letter that stands for the value could be one of the folder's own name, which is random.
    const lines: readonly ((value: string) => string)[] = [
      (value) => `chmod -R 0 ${HOLDER}${value}`,
      (value) => `rm -r ${HOLDER}${value}`,
      (value) => `chmod -R 0 ${above}${value}`,
      (value) => `tar -C ${above}${value} -xf b`,
      (value) => `unzip b -d ${above}/${value}`,
    ]
    areRefused(['$X', '${X}', '$(true)'].flatMap((value) => lines.map((line) => ({ kind: 'whole', line: line(value), plain: line('') }))))
  })
  it('is judged as the folder of the harness, for what changes or moves it', () => areRefused(byFolder(STORE).filter(({ plain }) => isRefused(plain))))
  it('is judged as a file of the harness, for what changes it', () => {
    const changed = byAction(STORE, 'config.json').filter(({ plain }) => isRefused(plain))
    assert.ok(changed.length >= 36)
    areRefused(changed)
  })
})

describe('a folder that is written out whole', () => {
  it('is judged as before where it is the home folder', () => {
    for (const line of ['grep -r x ~', 'grep -r x ~/', 'grep -r x "$HOME"', 'chmod -R 0 ~', 'chmod -R 0 /']) assert.ok(isRefused(line), line)
  })
})

describe('a name of a project with a value in it', () => {
  it('goes through, wherever the value stands and however it is written', () => goThrough(linesOf([...byPlace(PROJECT), ...byQuote(PROJECT)])))
  it('goes through where the value has a part of its own', () => {
    // A `case` in an output is not read, whatever it stands in.
    goThrough(linesOf(byNested({ KEYS: join(PROJECT, 'keys'), HOLDER: PROJECT, STORE, PROJECT })).filter((line) => !line.includes('$(case')))
  })
  it('goes through whatever the line does with it', () => goThrough(linesOf([...byAction(PROJECT), ...byFolder(PROJECT), ...byKnownValue(PROJECT)])))
  it('goes through where no more than the home folder, or one above it, is written out in front of the value', () => {
    const lines = ['grep -r x ~/$X*', 'env -C ~/$X grep -r x .', 'grep -r x ~/$X', 'grep -r x "$HOME/$X"', 'find ~/$X -name a', 'cd ~/$X; grep -r x .', 'cd "$D/"; grep -r x .', 'mv "$D"/a b', 'cat ~/$X*', 'ls ~/*$X*', 'cat "$D"/*', 'cat "$D"/*/*', 'cp -R /$X b', 'tar -C "$D/" -xf b', 'tar -C ~/$X -xf b', 'chmod -R u+w "$D/"']
    goThrough(lines)
    // The same where the home folder is a link to another disk.
    const home = homedir()
    symlinkSync(home, `${home}-link`)
    process.env['HOME'] = `${home}-link`
    try {
      goThrough(lines)
    } finally {
      process.env['HOME'] = home
    }
  })
  it('goes through with a dollar that stands for itself', () => {
    goThrough(["sed -i 's/a$/b/' src/a", "sed -i 's/^$/b/' src/a", 'sed -i "s/$/b/" src/a', "sed -i '$ d' src/a", "perl -pi -e 's/a$/b/' src/a", "touch 'a$'", 'chmod 644 "a$"', "echo a > 'a$'", "touch 'a$/b'", "cp a 'a$/b'", "awk -i inplace '/a$/ {print}' src/a", "tar -C 'a$' -xf b", "grep -rn 'a$' src"])
  })
  it('goes through with a value, or a dollar that stands for itself, in the code of a program or in an expression', () => {
    goThrough([
      "cd $D; awk '{print $2}' a; cd; ls",
      'cd $D; tar -xzf "$(awk "{print \\$2}" a)" -C b',
      "for d in a b; do cd $d; awk '{print $2\"/\"$3\" \"$8}' a; done",
      'grep -E "(^|/)a[^/]*\\.(sh|ps1)$|/b[^/]*\\.(sh|ps1)$|c" a',
      "node -e \"const s = Object.fromEntries(readdirSync('src', { recursive: true }).filter(n=>/\\.tsx?$/.test(n)).map(n=>['src/'+n,readFileSync('src/'+n,'utf8')]))\"",
      "sed -i 's/[Qg#%][^)]*\\\\)[$:]/[Qg]/' a.py",
    ])
  })
  it('goes through where another name than the one that is kept begins like it', () => {
    goThrough(['$X', '"${X}"', '$(true)'].flatMap((value) => [`cat ${KEYS}${value}-old/a`, `mv ${KEYS}${value}-old b`, `grep -r x ${HOLDER}${value}-old`]))
  })
  it('goes through where a command writes in a folder beside what is kept, or only the files that the line names', () => {
    goThrough(['', '$X', '$(true)'].flatMap((value) => [`tar -C ${STORE}/other${value} -xf b`, `git --work-tree=${join(TOP, 'store')}${value} checkout -- a`]))
  })
  it('goes through in the lines of every day', () => goThrough(EVERY_DAY))
  it('goes through where it only looks near to what is kept', () => goThrough(linesOf(nearby({ KEYS, HOLDER, STORE, PROJECT }))))
})
