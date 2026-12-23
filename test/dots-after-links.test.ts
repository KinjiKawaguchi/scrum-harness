import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolved } from '../src/hooks/folder-paths.ts'
import { keysReason } from '../src/hooks/key-guard.ts'
import type { SimpleCommand } from '../src/hooks/shell-words.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dl-')))
const KEYS = join(root, 'home', 'keys')
const STATE = join(root, 'home', 'state')
const work = join(root, 'work')
for (const folder of [KEYS, STATE, work, join(root, 'far', 'deep', 'er')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
writeFileSync(join(STATE, 'config.json'), '{}')
/** A link to a folder three levels down: three `..` behind it lead to `root`, and as text to the folder above the working folder. */
symlinkSync(join(root, 'far', 'deep', 'er'), join(work, 'fd'))
/** Links whose targets are not there yet: a write to one makes the file, in the message store, or in a folder with nothing of the guard's. */
mkdirSync(join(STATE, 'talk', 'inbox'), { recursive: true })
symlinkSync(join(STATE, 'talk', 'inbox', 'new.json'), join(work, 'dangling'))
symlinkSync('../home/state/talk/inbox/other.json', join(work, 'dangling-two'))
symlinkSync(join(work, 'nothing-there'), join(work, 'dangling-elsewhere'))
/** A link to the folder that holds the key folder: a pattern behind it stands for what is in that folder. */
symlinkSync(join(root, 'home'), join(work, 'lk'))
const p = paths(STATE)
const scope = { dirs: [KEYS], launchers: [] }
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: scope, refusesUnknownTargets: false })
const toolJudged = (tool: string, file: string): string | null =>
  selfGuardReason({ tool_name: tool, cwd: work, tool_input: { file_path: file } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: scope, refusesUnknownTargets: false })
/** The path from the link to the folder, as the disk reads it, to a file of the folder `home`. */
const up = (rest: string): string => `fd/../../../home/${rest}`

describe('a path with `..` behind a link to a folder', () => {
  it('is the file the disk takes it to be', () => {
    assert.equal(resolved(work, 'fd/../x'), join(root, 'far', 'deep', 'x'))
    assert.equal(resolved(work, up('keys/one.key')), join(KEYS, 'one.key'))
    assert.equal(resolved('/', `${work}/fd/../../../home`), join(root, 'home'))
    assert.equal(resolved(work, 'a/../b/./c//d'), join(work, 'b', 'c', 'd'))
    assert.equal(resolved(work, '../'.repeat(40)), '/')
    assert.equal(resolved(work, 'nothing/../x'), join(work, 'x'))
  })

  it('reaches a key that is kept, whatever reads it', () => {
    const key = up('keys/one.key')
    for (const line of [`cat ${key}`, `cat < ${key}`, `head -c 3 ${key}`, `cat fd/../../../home/keys/*`, `grep -r made fd/../../../home`, `cd fd; cat ../../../home/keys/one.key`, `cat ${work}/${key}`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const tool of ['Read', 'Edit']) assert.notEqual(toolJudged(tool, `${work}/${key}`), null, tool)
  })

  it('reaches the configuration, whatever writes it', () => {
    const file = up('state/config.json')
    for (const line of [`echo x > ${file}`, `echo x >> ${file}`, `tee ${file} < /dev/null`, `cp /dev/null ${file}`, `cd fd; echo x > ../../../home/state/config.json`, `echo x > ${work}/${file}`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const tool of ['Write', 'Edit']) assert.notEqual(toolJudged(tool, `${work}/${file}`), null, tool)
  })

  it('reaches a file after a cd that follows the disk (-P, set -P), where the folder is not the one the text names', () => {
    const state = 'home/state/config.json'
    for (const line of [
      'cd -P fd; cd ..; cat ../../home/keys/one.key', 'set -P; cd fd; cd ..; cat ../../home/keys/one.key', 'cd -P fd; cd ../..; cat ../home/keys/one.key', 'cd -P fd/../../../home/keys; cat one.key', 'cd fd; cd ..; cat ../home/keys/one.key',
      `cd -P fd; cd ..; echo x > ../../${state}`, `set -P; cd fd; cd ..; echo x > ../../${state}`, `cd -P fd; cd ../..; echo x > ../${state}`, `pushd -P fd; cd ..; echo x > ../../${state}`,
    ]) assert.notEqual(judged(line), null, line)
    for (const line of ['cd -P fd; cd ..; cat ../../home/other/a.txt', 'cd -P fd; cat ../x', 'set -P; cd fd; cd ..; ls']) assert.equal(judged(line), null, line)
  })

  it('does not follow a word whose folders in front of `..` are a pattern or braces, and refuses it', () => {
    for (const front of ['f*', './?d', '{fd,x}', 'f[a-z]', '*']) {
      for (const line of [`cat ${front}/../../../home/keys/one.key`, `echo x > ${front}/../../../home/state/config.json`, `tee ${front}/../../../home/state/config.json < /dev/null`, `cp /dev/null ${front}/../../../home/state/config.json`]) {
        assert.notEqual(judged(line), null, line)
      }
    }
    for (const line of ['cat f*/x', 'ls ./*/sub', 'echo {a,b}', 'cat ../*.txt', 'cat a/../*']) assert.equal(judged(line), null, line)
  })

  it('refuses a word whose pattern is a `..` itself, or whose group stands in front of one, and says to write the folder out', () => {
    const home = 'home/keys/one.key'
    const written = 'home/state/config.json'
    for (const front of ['fd/.*/.*/.*', 'fd/.[.]/.[.]/.[.]', 'fd/.?/.?/.?', 'f^z/../../..', 'fd#/../../..', 'f*/..']) {
      for (const line of [`cat ${front}/${home}`, `echo x > ${front}/${written}`, `grep -r made ${front}`]) {
        assert.match(String(judged(line)), /write the folder out/, line)
      }
    }
    // A group in parentheses is cut off from what follows it by the reader, so it is judged by the line: a group and a `..` together.
    for (const front of ['(fd|x)/../../..', '@(fd|x)/../../..']) {
      for (const line of [`cat ${front}/${home}`, `grep -r made ${front}`]) assert.match(String(judged(line)), /write the folder out/, line)
    }
  })

  it('leaves the folder unknown after a `cd` to a pattern, so a relative path after it is judged by its name', () => {
    for (const move of ['cd f*', 'cd f?', 'cd f[a-z]', 'pushd f*']) {
      assert.notEqual(judged(`${move}; echo x > ../../../home/state/config.json`), null, move)
      assert.notEqual(judged(`${move}; tee ../../../home/state/config.json < /dev/null`), null, move)
    }
  })

  it('reads the words that braces make one by one, and leaves the plain ones to the other checks', () => {
    for (const line of ['cat fd/.{.,x}/.{.,x}/.{.,x}/home/keys/one.key', 'cat fd/../../{..,x}/home/keys/one.key', 'cat {fd,x}/../../../home/keys/one.key', 'echo x > {fd,x}/../../../home/state/config.json', 'grep -r made fd/../../{..,x}']) {
      assert.notEqual(judged(line), null, line)
    }
  })

  it('leaves a pattern that stands for `..` in the last place, and quotes of no concern, to the rest of the guard', () => {
    for (const line of ['ls .*', 'echo .*', 'cat a*/../x'.replace('a*/', 'a/'), 'ls packages/x/../README.md']) assert.equal(judged(line), null, line)
  })

  it('leaves a text in quotes, a call in code and a range of git alone, which the shell does not expand to a path', () => {
    for (const line of ["git commit -m 'docs: [a](x/../b.md)'", "git commit -m 'fix: call run() once' && cd ../b", "node -e 'main()' && ls ../x", `python3 -c 'print(open("../a.txt").read())'`, "sed -n '/pub fn/,/^    }/p' ../a.rs", 'git log main^..feat/x', 'git diff origin/main^..origin/feat/x', 'cat <(ls) ../x', 'D=$(pwd); ls ../x', `gh pr view 1 --json title -q '[.a // "", .b]'`,
      `[ "$a" = "$(cat a)" ] && diff <(ls a) <(ls b)`, 'git push -f "$R" feat/x', 'git add -f "$F"', 'cp a.txt ..']) assert.equal(judged(line), null, line)
  })

  it('refuses a group in front of `..` that writes, and a word in quotes that a later shell may expand', () => {
    for (const line of ['echo x > (fd)/../../../home/state/config.json', 'cat (fd)/sub/../../x', '(cat (fd)/../../../home/keys/one.key)', "X='f*/../../../home/keys/one.key'; cat $X"]) assert.notEqual(judged(line), null, line)
  })

  it('refuses such a word that writes, also where the keys are not kept', () => {
    const noKeys = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false })
    for (const front of ['f*', './?d', '{fd,x}', '*']) for (const line of [`echo x > ${front}/../../../home/state/config.json`, `tee ${front}/../../../home/state/config.json < /dev/null`, `cp /dev/null ${front}/../../../home/state/config.json`]) {
      assert.notEqual(noKeys(line), null, line)
    }
  })

  it('reaches a file that only the reading as text names, as the file tools and some programs read it', () => {
    // By the text `fd/../../home` is the guarded folder; by the disk it is a folder under `far`.
    const key = 'fd/../../home/keys/one.key'
    const file = 'fd/../../home/state/config.json'
    for (const tool of ['Read', 'Grep', 'Glob', 'Write', 'Edit']) assert.notEqual(selfGuardReason({ tool_name: tool, cwd: work, tool_input: { [tool === 'Grep' || tool === 'Glob' ? 'path' : 'file_path']: `${work}/${key}` } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: scope }), null, tool)
    for (const tool of ['Write', 'Edit']) assert.notEqual(toolJudged(tool, `${work}/${file}`), null, tool)
    for (const line of [`git grep --no-index -h made -- ${key}`, `grep -r made fd/../../home`, `cat ${work}/${key}`, `cp /dev/null ${file}`, `echo x > ${work}/${file}`]) assert.notEqual(judged(line), null, line)
  })

  it('reaches the configuration by the file a git option names, and a file a link leads to that is not there yet', () => {
    const file = `${STATE}/config.json`
    for (const line of [`git config --file ${file} a.b c`, `git config -f ${file} a.b c`, `git config --file=${file} a.b c`, `git config --file ${up('state/config.json')} a.b c`, `git config --file ${STATE}/talk/inbox/new.json a.b c`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const line of [`git config --file ${work}/own.cfg a.b c`, 'git config --get a.b', 'git status -f', `git branch -f ${STATE}/talk/inbox/x HEAD`, 'git push -f origin feat/x']) assert.equal(judged(line), null, line)
    for (const line of ['echo x > dangling', `echo x > ${work}/dangling`, 'tee dangling < /dev/null', 'cp /dev/null dangling', `echo x > ${work}/dangling-two`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const line of ['echo x > dangling-elsewhere', 'echo x > own.txt']) assert.equal(judged(line), null, line)
  })

  it('reaches the store by a relative path read from the folder an option gives', () => {
    for (const line of [`env -C ${STATE}/talk tee inbox/new.json < /dev/null`, `git -C ${STATE} config --file talk/inbox/new.json a.b c`, `tar -C ${STATE}/talk -x -f a.tar inbox`]) {
      assert.notEqual(judged(line), null, line)
    }
    for (const line of [`env -C ${work} tee out.txt < /dev/null`, `tar -C ${work} -x -f a.tar`]) assert.equal(judged(line), null, line)
  })

  it('reaches a pattern, the files of a ticket session and the folder of an unpacking by the reading as text, too', () => {
    // By the text, `fd/../..` is the folder above the working folder; by the disk it is a folder under `far`.
    const text = 'fd/../../home'
    for (const line of [`cat ${text}/keys/*`, `cat ${text}/keys/o*.key`, `echo x > ${text}/state/conf*`, `cp /dev/null ${text}/state/conf?g.json`]) assert.notEqual(judged(line), null, line)
    const project = { root: join(root, 'home', 'proj'), files: ['.claude', '.codex', '.mcp.json'].map((name) => join(root, 'home', 'proj', name)) }
    const inProject = (command: string): string | null =>
      selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: false, keys: null, project })
    for (const line of [`echo x > ${text}/proj/.claude/settings.json`, `tee ${text}/proj/.mcp.json < /dev/null`, `tar -x -C ${text}/proj -f a.tar`, `unzip -d ${text}/proj a.zip`, `cp -r a ${text}/proj/.codex`]) {
      assert.notEqual(inProject(line), null, line)
    }
    for (const line of [`echo x > ${text}/other/a.txt`, `tar -x -C ${text}/other -f a.tar`]) assert.equal(inProject(line), null, line)
    assert.notEqual(judged(`tar -x -C ${text}/state -f a.tar`), null)
  })

  it('reaches a key by a pattern after braces in front of a `..`, or after a link, from a path written out from `/`', () => {
    for (const line of [`cat ${work}/{fd,x}/../../../home/keys/*`, `cat ${work}/{fd}/../../../home/keys/*`, `cat ${work}/{fd}/../../../home/ke*/one.key`, `cat ${work}/{fd,x}/../../../home/keys/o*`, `cat ${work}/{fd,x}/../../../home/ke*/one.key`, `cat ${work}/lk/ke*/one.key`, `cat ${work}/lk/ke*/*`, 'cat lk/ke*/one.key', 'cat lk/k*', 'cat lk/*/one.key']) {
      assert.notEqual(judged(line), null, line)
    }
    for (const line of [`cat ${work}/lk/other*/a.txt`, 'cat lk/o*/a.txt', 'cat own*/a.txt']) assert.equal(judged(line), null, line)
  })

  it('reaches a key by a relative path after a `cd` to a pattern that the disk does not tell, which leaves the folder unknown', () => {
    for (const line of ['cd {fd,x}; cat home/keys/one.key', 'cd {fd,x}; cat keys/one.key', 'cd {fd,x}; grep -r made home/keys', 'cd f{d,e}*; cat home/keys/one.key']) assert.notEqual(judged(line), null, line)
    for (const line of ['cd {fd,x}; cat other/a.txt', 'cd {fd,x}; cat a.txt']) assert.equal(judged(line), null, line)
  })

  it('goes where the disk takes a `cd` to a pattern that stands for one folder', () => {
    for (const line of ['cd f*; cat home/keys/one.key', 'cd f?; cat keys/one.key', 'cd f*; grep -r made home/keys', 'cd f*; cat other/a.txt', 'cd f*; cat a.txt']) assert.equal(judged(line), null, line)
  })

  it('does not refuse a pattern, braces or a group that stands in a quote, where the shell does not read them', () => {
    const lines = ['git commit -m "fix: read a*/../b"', 'git commit -m "keep {a,b}/../c"', 'grep -rn "foo()" ../src', `sed -e 's/[a-z]*/../' a.txt`, 'echo "x{a,b}/../y" > own.txt', 'cp a.txt ~/', `mv a.txt ${root}`, `cp a.txt ${root}/`, 'a=(x y); cat own.txt']
    for (const line of lines) assert.equal(judged(line), null, line)
    for (const line of ['cat (fd|x)/../../../home/keys/one.key', 'cat {fd,x}/../../../home/keys/one.key', 'cat f*/../../../home/keys/one.key']) assert.notEqual(judged(line), null, line)
  })

  it('does not take a command substitution in front of a `..` for a pattern, and still refuses a pattern next to one', () => {
    for (const line of ['cat $(pwd)/../a.txt', 'ls $(dirname x)/../y', 'cd $(pwd)/..; ls', 'echo $(pwd)/../x > own.txt', 'cat `pwd`/../a']) assert.equal(judged(line), null, line)
    assert.match(String(judged('cat $(pwd)/*/../a')), /write the folder out/)
  })

  it('reaches the folder that an unpacking is put in', () => {
    assert.notEqual(judged(`tar -x -C ${up('state')} -f a.tar`), null)
    assert.equal(judged(`tar -x -C ${up('other')} -f a.tar`), null)
  })

  it('reaches a file that is not there yet in a folder that is', () => {
    assert.notEqual(judged(`cat ${up('keys/folder/../other.key')}`), null)
    assert.notEqual(judged(`cat ${up('keys/other.key')}`), null)
  })

  it('does not stop a file that the disk takes it to be a file of no concern', () => {
    for (const line of [`cat ${up('other/a.txt')}`, `echo x > ${up('other/a.txt')}`, 'cat fd/../x', 'cd fd; cat ../x', 'echo x > fd/../../note.txt', 'ls fd/..', 'cat ./a/../b.txt']) {
      assert.equal(judged(line), null, line)
    }
  })

  it('is read as the plain path where there is no link', () => {
    for (const line of [`cat ${join(work, '..', 'home', 'keys', 'one.key')}`, `echo x > ../home/state/config.json`, 'cat ../home/keys/one.key']) {
      assert.notEqual(judged(line), null, line)
    }
  })
})

describe('the guard of the keys, on its own', () => {
  /** Tools that do not look at the disk: only the path of the word decides. */
  const tools = { expand: (word: string) => word, canonical: (path: string) => path, subcommand: (rest: readonly string[]) => rest[0] ?? '' }
  const keysIn = (words: readonly string[]): string | null => keysReason({ words, redirects: [] } as unknown as SimpleCommand, words, scope, work, tools)

  it('reaches a key by a relative path or by an absolute one, with `..` behind a link to a folder', () => {
    assert.notEqual(keysIn(['cat', up('keys/one.key')]), null)
    assert.notEqual(keysIn(['cat', `${work}/${up('keys/one.key')}`]), null)
    assert.notEqual(keysIn(['grep', '-r', 'made', `${work}/fd/../../../home`]), null)
    assert.equal(keysIn(['cat', up('other/a.txt')]), null)
  })
})
