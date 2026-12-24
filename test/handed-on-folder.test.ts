import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { allCommands } from '../src/hooks/command-reach.ts'
import { foldersItStartsIn } from '../src/hooks/folder-paths.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = '/made-up/top'
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${TOP}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${TOP}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

/** Texts that reach a file of the guard from TOP and nowhere else. */
const TEXTS = ['cat agent-keys/one.key', 'cat */one.key', 'cd agent-keys && cat one.key', '(cat agent-keys/one.key)', '(cd /tmp; ls); cat agent-keys/one.key', 'cp x scrum/config.json', 'cd scrum; ls; cp x config.json']
/** Ways to hand a text (`TEXT`) to a shell. */
const HANDS = ["bash -c 'TEXT'", "env A=b sh -c 'TEXT'", "tmux new 'TEXT'", "find . -exec sh -c 'TEXT' ';'", "parallel ::: 'TEXT'", "bash <<< 'TEXT'", "echo 'TEXT' | sh", "bash -c \"sh -c 'TEXT'\""]
/** Ways to change the folder for it (`HAND`) and for nothing else, with the folder in `TOP`. */
const PLACES = ['(cd TOP; HAND)', '(cd TOP && HAND)', '(cd TOP; (HAND))', 'echo $(cd TOP; HAND)', 'echo `cd TOP; HAND`', '(cd /tmp; ls); (cd TOP; HAND)', '(cd TOP; bash -c "cd /tmp"; HAND)', '(cd TOP/scrum; cd ..; HAND)', '(cd TOP; HAND; ls) | cat', 'if true; then (cd TOP; HAND); fi']
const OPTIONS = ['env -C TOP', 'env --chdir=TOP', 'env --chdir TOP', 'env -CTOP', 'sudo -D TOP', 'sudo --chdir=TOP', 'env -C /made-up env -C top', 'parallel --wd TOP', 'parallel --workdir TOP', 'systemd-run --working-directory=TOP', 'pnpm -C TOP exec', 'pnpm --dir TOP exec', 'npm --prefix TOP exec --', 'yarn --cwd TOP exec', 'acme --directory TOP']

const lines = (texts: readonly string[], top: string): readonly string[] => [
  ...PLACES.flatMap((place) => HANDS.filter((hand) => !(place.includes('`') && hand.includes('"'))).map((hand) => place.replace('HAND', () => hand))),
  ...OPTIONS.flatMap((option) => [`${option} sh -c 'TEXT'`, `(ls; ${option} bash -c 'TEXT')`]), "env -C TOP bash <<< 'TEXT'", "parallel --wd TOP ::: 'TEXT'", "echo 'TEXT' | parallel --wd TOP", "env -C TOP bash <<'E'\nTEXT\nE", "echo 'TEXT' | env -C TOP sh",
].flatMap((line) => texts.map((text) => line.replaceAll('TOP', top).replace('TEXT', () => text)))

describe('a text that is handed to a shell', () => {
  it('is judged in the folder it runs in', () => { for (const line of lines(TEXTS, TOP)) assert.ok(isRefused(line), line) })
  it('is let through where that folder holds nothing of the guard, and where the text reaches nothing of it', () => {
    const plain = ["bash -c 'TEXT'", "env A=b sh -c 'TEXT'", "bash <<< 'TEXT'", "echo 'TEXT' | sh"].flatMap((hand) => ['(cd TOP; HAND)', '(cd TOP && HAND)', 'echo $(cd TOP; HAND)', '(cd TOP; HAND; ls) | cat'].map((place) => place.replace('HAND', () => hand)))
    const all = [...plain, "env -C TOP sh -c 'TEXT'", "sudo -D TOP bash -c 'TEXT'", "(ls; pnpm --dir TOP exec sh -c 'TEXT')", "env -C TOP bash <<< 'TEXT'"]
    for (const line of all) for (const [text, top] of [['cat agent-keys/one.key', '/work/other'], ['cp x scrum/config.json', '/work/other'], ['npm test', TOP], ['cp x out/a.json', TOP], ['cd out && cat a.txt', TOP]] as const) assert.ok(!isRefused(line.replace('TOP', top).replace('TEXT', () => text)), line)
  })
  it('is not judged in the folder of a group that it does not stand in', () => {
    for (const text of ['cat agent-keys/one.key', '(cat agent-keys/one.key)', 'cp x scrum/config.json']) for (const line of [`(cd ${TOP}; ls); bash -c '${text}'`, `(cd ${TOP}); (bash -c '${text}')`, `(cd ${TOP}; sh -c ls); (bash -c '${text}')`, `env -C ${TOP} sh -c ls; bash -c '${text}'`]) assert.ok(!isRefused(line), line)
  })

  it('is judged in the time a hook has, in a line of many groups', () => {
    const before = process.cpuUsage()
    for (const line of ["(cd a; bash -c 'ls'); ".repeat(1_000), `(${"cd a; sh -c '(ls)'; ".repeat(1_000)})`, `env ${'-C a '.repeat(3_000)} sh -c ls`, `${'('.repeat(500)}bash -c ls${')'.repeat(500)}`]) isRefused(line)
    const { user, system } = process.cpuUsage(before)
    assert.ok((user + system) / 1e6 < 20, `${(user + system) / 1e6} s`)
  })
})

describe('the folder that a command starts another one in', () => {
  it('is given by an option, behind it or in the same word', () => {
    assert.deepEqual(foldersItStartsIn(['env', '-C', 'a', 'env', '-Db', '--chdir=c', '--cwd', 'd', '--wd=e', '--dir', 'f', '--prefix=g', '--workdir', 'h', '--work-dir=i', '--working-dir', 'j', '--working-directory=k', '--directory', 'l']), [...'abcdefghijkl'])
    assert.deepEqual(foldersItStartsIn(['ls', '-c', 'a', '--chdirs', 'b', '--directories=c', 'x-C', 'a', 'x-Ca', 'x--dir=a', '-C']), [])
    assert.deepEqual(foldersItStartsIn(['env', '-Ca\nb', '--dir=c\nd']), ['a\nb', 'c\nd'])
  })
})

describe('the commands of a text that is handed on', () => {
  const placesOf = (line: string): readonly (readonly [string, string])[] => allCommands(line).map(({ words, scope }) => [words.join(' '), (scope ?? []).join(' ')] as const)
  it('stand in the group of the command that hands them on, in a place of their own there', () => {
    assert.deepEqual(placesOf("(ls; sh -c 'a; (b; (c))')").slice(2), [['a', '1g text'], ['b', '1g text 1/1g'], ['c', '1g text 1/1g 2g']])
    assert.deepEqual(placesOf("sh -c 'a; (b)'").slice(1), [['a', ''], ['b', '0/1g']])
  })
  it('stand behind the folders that options give, each command of a line in a place of its own', () => {
    assert.deepEqual(placesOf("(env -C x sh -c 'a'); env -C y -C z sh -c '(b)'").slice(2), [['cd x', '1g text 0option'], ['a', '1g text 0option'], ['cd y', '1option'], ['cd z', '1option'], ['b', '1option 1/1g']])
  })
  it('are none, and no folder either, where a command hands nothing on', () => {
    assert.deepEqual(placesOf('(ls -C x)'), [['ls -C x', '1g']])
  })
})
