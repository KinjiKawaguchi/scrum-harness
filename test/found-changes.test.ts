import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { changesFound, type Writes } from '../src/hooks/found-changes.ts'
import { asFind } from '../src/hooks/search-operands.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made, read or changed in them. */
const TOP = '/made-up/top/alice'
const STATE = `${TOP}/tools/scrum`
const KEYS = `${TOP}/keys/agent-keys`
const isRefused = (command: string, keys: readonly string[] = [], refusesUnknownTargets = true): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STATE), { isStoreGuarded: keys.length === 0, keys: keys.length === 0 ? null : { dirs: keys, launchers: [] }, refusesUnknownTargets }) !== null

/** Programs that write to the file at `{}`. */
const CHANGES = [
  'sed -i s/a/b/ {}', 'perl -pi -e s/a/b/ {}', 'truncate -s 0 {}', 'touch {}', 'cp a {}', 'install a {}', 'tee {}', 'dd if=a of={}', 'sort -o {} a', 'sort --output={} a', 'vim -es -c wq {}', "awk -i inplace '{print}' {}",
  'rsync -t a {}', 'rsync -at a {}', 'sudo sed -i s/a/b/ {}', 'env A=b nice sed -i s/a/b/ {}', `python3 -c 'import sys; open(sys.argv[1], "w").write("x")' {}`, `node -e 'fs.writeFileSync(process.argv[1], "x")' {}`,
]
/** The same by the text of a shell, which gets the file as one of its own words. */
const BY_A_SHELL = [`sh -c 'sed -i s/a/b/ "$1"' _ {}`, `bash -c 'for f; do echo x > "$f"; done' _ {}`, `sh -c 'cp a "$@"' _ {}`, `sh -c 'cp a "\${1}"' _ {}`, `bash -c 'for f; do cp a "\${f}"; done' _ {}`, `sh -c 'cp a {}'`, `sh -c 'true; tee {} < a'`]
/** Programs that only read the file at `{}`. */
const READS = [
  'cat {}', 'wc -l {}', 'grep -l x {}', 'sed -n p {}', 'jq . {}', 'cp {} /tmp/x', 'cp -t /tmp/x {}', 'cp --target-directory=/tmp/x {}', 'cp --target-directory /tmp/x {}', 'cp -vt /tmp/x {}', 'cp -t/tmp/x {}', 'cp {} {}.bak', 'sort {}', 'dd if={} of=/tmp/x',
  `sh -c 'wc -l "$1"' _ {}`, `python3 -c 'import json, sys; print(json.load(open(sys.argv[1])))' {}`,
]
/** Searches that find a guarded file, with the program at `@`. */
const RUNS = [
  `find ${TOP} -name config.json -exec @ \\;`, `find ${TOP} -type f -exec @ +`, `find -L ${dirname(STATE)} -name '*.json' -execdir @ \\;`, `find ${dirname(STATE)} -name x -prune -o -type f -ok @ \\;`, `cd ${TOP}; find . -name config.json -exec @ \\;`, `cd ${TOP} && find -name config.json -exec @ \\;`,
  `find ${TOP} -name applied-settings.json -exec @ \\;`, `find ${TOP} -name x -exec true \\; -o -name config.json -exec @ \\;`, `fd config.json ${TOP} -x @`, `fd -t f . ${TOP} -X @`, `fdfind -e json . ${TOP} --exec @`, `fd . ${TOP} --exec-batch @`, `fd config.json ${TOP} -x cat {} \\; -x @`, `fd -x @ \\; config.json ${TOP}`,
]
/** Searches that hand what they find on by a pipe. */
const LISTS = [
  `find ${TOP} -name config.json`, `cd ${TOP}; find .`, `cd ${TOP}; find -name config.json`, `grep -rl x ${TOP}`, `grep -rl x ${TOP} --include='*.json'`, `cd ${TOP}; grep -rl x`, `rg -l x ${TOP}`, `rg --files ${TOP}`, `rg --files -g '*.json' ${TOP}`, `cd ${TOP}; rg -l x`, `fd config.json ${TOP}`, `fd -e json . ${TOP}`,
]
const each = (searches: readonly string[], programs: readonly string[]): readonly string[] => searches.flatMap((search) => programs.map((program) => search.replace('@', () => program)))

describe('a search that runs a program on a guarded file', () => {
  it('is refused where the program writes to the files that it is given', () => {
    for (const line of each(RUNS, [...CHANGES, ...BY_A_SHELL])) assert.ok(isRefused(line), line)
  })
  it('is refused by the text of a shell also where a file that is not known is let go', () => {
    for (const line of [...each(RUNS, BY_A_SHELL.filter((one) => one.endsWith('_ {}'))), `find ${TOP} -name config.json | xargs sh -c 'cp a "$@"' _`, `find ${TOP} -name config.json | xargs sh -c 'cp a $*' _`, `fd config.json ${TOP} -X sh -c 'cp a "$@"' _`]) assert.ok(isRefused(line, [], false), line)
    for (const line of each(RUNS, READS)) assert.equal(isRefused(line, [], false), false, line)
  })
  it('is refused in a folder that the line does not show, by the names that it asks for', () => {
    for (const tests of ['-name config.json', '-name applied-settings.json', '-name held-delegations.json', '-type f']) assert.ok(isRefused(`find "$D" ${tests} -exec sed -i s/a/b/ {} \\;`), tests)
    assert.equal(isRefused(`find "$D" -name '*.ts' -exec sed -i s/a/b/ {} \\;`), false)
  })
  it('goes through where the program only reads them', () => {
    for (const line of each(RUNS, READS)) assert.equal(isRefused(line), false, line)
  })
  it('is refused for a file below a folder that it finds', () => {
    for (const line of [`find ${TOP} -type d -name scrum -exec cp a {}/config.json \\;`, `fd config.json ${TOP} -x cp a {//}/config.json`]) assert.ok(isRefused(line), line)
  })
  it('goes through where its folder or its tests leave the guarded files out', () => {
    for (const search of ["find /work/app -type f -exec @ +", `find ${TOP} -name '*.ts' -exec @ +`, `find ${TOP}/other -type f -exec @ +`, `fd -e ts . ${TOP} -x @`, 'fd . src -x @', 'find . -name config.json -exec @ +']) for (const line of each([search], CHANGES)) assert.equal(isRefused(line), false, line)
  })
  it('is refused where a key is what it finds', () => {
    for (const line of [`find ${TOP} -name '*.key' -exec sed -i s/a/b/ {} +`, `fd . ${TOP} -x sed -i s/a/b/`]) assert.ok(isRefused(line, [KEYS]), line)
  })
})

describe('a search that hands a guarded file to a program by its input', () => {
  it('is refused where the program writes to it, whether it stands at the end or in the place of a mark', () => {
    for (const line of each(LISTS.map((list) => `${list} | xargs -I{} @`), CHANGES)) assert.ok(isRefused(line), line)
    for (const line of each(LISTS.map((list) => `${list} | xargs @`), CHANGES.filter((one) => /[^=] \{\}$/.test(one)).map((one) => one.replace(/ \{\}$/, '')))) assert.ok(isRefused(line), line)
    for (const line of [`find ${TOP} -name config.json -print0 | xargs -0 sed -i s/a/b/`, `find ${TOP} | grep json | xargs sudo sed -i s/a/b/`, `find ${TOP} | xargs -I F cp a F`, `find ${TOP} > l; xargs sed -i s/a/b/ < l`, `find ${TOP} | parallel sed -i s/a/b/ {}`, `find ${TOP} | xargs -n1 cp a`, `find ${TOP} | xargs -I{} -n1 cp a`, `find ${TOP} | xargs -I{} -n1 cp {}`, `find ${TOP} | xargs -I{} -L1 cp {}`, `find ${TOP} | xargs -I{} -n1 sort {} -o`]) assert.ok(isRefused(line), line)
    for (const list of ['find -name config.json', 'rg --files', 'fd config.json']) for (const line of [`cd ${TOP}; ${list} | parallel sed -i s/a/b/ {}`, `cd ${TOP}; ${list} | parallel sed -i s/a/b/`]) assert.ok(isRefused(line), line)
    for (const list of ['rg x', 'grep -r x', 'grep -rn x .']) assert.ok(isRefused(`cd ${TOP}; ${list} | cut -d: -f1 | xargs sed -i s/a/b/`), list)
  })
  it('is refused where the search looks through the working folder although a pipe or a redirection stands beside it', () => {
    for (const list of ['ls | rg --files', 'ls | ag -g x', 'ls | ag -lg x', 'ls | grep -r x', 'ls | fd x', 'ls | rg x .', 'ls; rg x', 'ls | cat; rg x', 'rg x < /dev/null', 'ls | rg x < /dev/null', 'ls | xargs rg x', 'ls | xargs rg x < a', 'ls | (cat; rg x)', 'ls | while read a; do rg x; done']) assert.ok(isRefused(`cd ${TOP}; ${list} | cut -d: -f1 | xargs sed -i s/a/b/`), list)
  })
  it('goes through where the search only filters what it is given', () => {
    for (const list of ['ls | rg x', 'ls | rg "log$"', 'ls | ag x', 'ls | rg -v x', 'ls | rg -e x', 'ls | rg "$(cat a)"', 'ls | cat | rg x', 'ls | env A=b rg x', 'find other -type f | rg pdf', 'git diff --name-only | rg ts$', 'rg x < list', 'ag x < list', 'rg x <<< "a b"', 'rg x <<E | xargs rm\na\nE\nls', '(ls; ls b) | rg x', '{ ls; ls b; } | rg x', 'ls | (rg x)']) for (const program of ['rm', 'sed -i s/a/b/']) assert.equal(isRefused(`cd ${TOP}; ${list} | xargs ${program}`), false, list)
    assert.equal(isRefused(`cd ${TOP}; ls | rg x | parallel sed -i s/a/b/ {}`), false)
  })
  it('goes through where the program only reads it', () => {
    for (const line of each(LISTS.map((list) => `${list} | xargs -I{} @`), READS.filter((one) => !one.startsWith('sh ')))) assert.equal(isRefused(line), false, line)
    for (const line of [`find ${TOP} | xargs ls; echo a | xargs sed -i s/a/b/`, `rg --files ${TOP} | xargs cp -t /tmp/x`, `find ${TOP} -name config.json | xargs sh -c 'wc -l "$@" > ${TOP}/other/count' _`, `find ${TOP} -name config.json | xargs sh -c 'cp "$1" ${TOP}/other/b' _`, 'rg x | cut -d: -f1 | xargs sed -i s/a/b/']) assert.equal(isRefused(line), false, line)
  })
  it('goes through where the search leaves the guarded files out', () => {
    for (const list of ['find src', 'rg -l x', 'grep -rl x .', `find ${TOP} -name '*.ts'`, `grep -rl x --include='*.ts' ${TOP}`, `rg -l x -g '*.ts' ${TOP}`, `fd -e ts . ${TOP}`]) assert.equal(isRefused(`${list} | xargs sed -i s/a/b/`), false, list)
  })
})

describe('a search as the find that finds the same files', () => {
  it('has its folders and the names that its options ask for', () => {
    assert.deepEqual(asFind('rg', ['-l', 'x', 'src', 'docs']), { roots: ['src', 'docs'], tests: [] })
    assert.deepEqual(asFind('rg', ['--files', '-g', '*.ts', '--glob=*.md', 'src']), { roots: ['src'], tests: ['(', '-iname', '*.ts', '-o', '-iname', '*.md', ')'] })
    assert.deepEqual(asFind('grep', ['-rl', 'x', '--include=*.ts']), { roots: ['.'], tests: ['(', '-iname', '*.ts', ')'] })
    assert.deepEqual(asFind('fd', ['-e', 'ts', 'x', 'src']), { roots: ['src'], tests: ['(', '-iname', '*.ts', ')'] })
  })
  it('leaves nothing out by a pattern that takes files away, or that is not one of a name alone', () => {
    for (const pattern of ['!*.json', 'src/*.ts', '*.{ts,json}']) assert.deepEqual(asFind('rg', ['-l', 'x', '-g', pattern, 'src']), { roots: ['src'], tests: [] }, pattern)
  })
  it('has every command of fd, with the file at its end where no mark stands in it', () => {
    assert.deepEqual(asFind('fd', ['x', 'src', '-x', 'wc', '-l']), { roots: ['src'], tests: ['(', '-exec', 'wc', '-l', '{}', ';', ')'] })
    assert.deepEqual(asFind('fd', ['-x', 'cp', '{}', 'a', ';', '--exec-batch=x', 'src', '-X', 'rm', '{//}/a']), { roots: ['.'], tests: ['(', '-exec', 'cp', '{}', 'a', ';', ',', '-exec', 'rm', '{}/a', ';', ')'] })
  })
  it('is none for a program that is not a search of folders', () => {
    assert.equal(asFind('ls', ['src']), null)
    assert.equal(asFind('grep', ['x', 'a']), null)
  })
})

describe('the word that stands for a file that was found', () => {
  const writesAny: Writes = (_, words, isFile) => words.slice(1).some(isFile)
  it('is the mark alone or a name below it, and not the name of another file', () => {
    for (const word of ['{}', './{}', '{}/a', '{}*', 'of={}', '--output={}']) assert.ok(changesFound(['x', word], writesAny), word)
    for (const word of ['{}.bak', 'a{}', 'a/{}', '{']) assert.equal(changesFound(['x', word], writesAny), false, word)
  })
})
