import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configPath } from '../src/config.ts'
import { asNamedProgram } from '../src/hooks/front-forms.ts'
import { commandStrings } from '../src/hooks/script-words.ts'
import { selfGuardReason, type GuardScope } from '../src/hooks/self-guard.ts'
import { UNKNOWN_READER_REASON } from '../src/hooks/store-readers.ts'
import { paths, type Paths } from '../src/store.ts'

type Ask = { readonly reason: (command: string) => string | null; readonly refused: (command: string) => boolean; readonly store: string; readonly key: string; readonly keys: string; readonly state: string }

/** A store, a key folder and a worktree of their own. */
function asked(): Ask {
  const root = mkdtempSync(join(tmpdir(), 'scrum-front-'))
  const p: Paths = paths(join(root, 'state'))
  const keys = join(root, 'keys')
  const work = join(root, 'work')
  for (const folder of [p.dir, keys, join(work, '.claude')]) mkdirSync(folder, { recursive: true })
  const scope: GuardScope = { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true, project: { root: work, files: [join(work, '.claude')] } }
  const reason = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, scope)
  return {
    reason,
    refused: (command) => reason(command) !== null,
    store: configPath(p.dir),
    key: join(keys, 'worker.key'),
    keys,
    state: p.dir,
  }
}

describe('a file named by a program in front of a command', () => {
  let ask: Ask
  beforeEach(() => {
    ask = asked()
  })

  const refuses = (lines: readonly string[]): void => {
    for (const line of lines) assert.ok(ask.refused(line), line)
  }

  it('is judged as a key that is read, in each way the option is written', () => {
    const { key, keys } = ask
    refuses([
      `xargs -a ${key} echo`,
      `xargs -a${key} echo`,
      `xargs -0a ${key} echo`,
      `xargs -0a${key} echo`,
      `xargs --arg-file=${key} echo`,
      `xargs --arg-file ${key} echo`,
      `env xargs -a ${key} echo`,
      `bash -c 'xargs -a ${key} echo'`,
      `bwrap --ro-bind ${keys} /k cat /k/one.key`,
      `proot -b ${keys}:/k cat /k/one.key`,
      `proot -b${keys}:/k cat /k/one.key`,
      `proot --bind=${keys}:/k cat /k/one.key`,
      `chpst -e ${keys} env`,
      `/usr/bin/time -o ${key} echo x`,
      `flock ${key} echo x`,
    ])
  })

  it('is judged also where it looks like an assignment behind the program in front, and not where the shell takes it', () => {
    const { key } = ask
    refuses([`nice() { dd "$@"; }; nice if=${key}`, `ln -s /bin/dd nohup; ./nohup if=${key}`])
    for (const line of [`KEY=${key} nohup ls`, `env KEY=${key} node a.js`]) assert.ok(!ask.refused(line), line)
  })

  it('is judged as a file that is written, where the program writes it', () => {
    const { store, state } = ask
    refuses([
      `/usr/bin/time -o ${store} echo x`,
      `/usr/bin/time -o${store} echo x`,
      `/usr/bin/time -ao ${store} echo x`,
      `/usr/bin/time -lo ${store} echo x`,
      `/usr/bin/time -hlo${store} echo x`,
      `/usr/bin/time --output=${store} echo x`,
      `/usr/bin/time --output ${store} echo x`,
      `command time -o ${store} echo x`,
      `env time -o ${store} echo x`,
      `cd ${state} && /usr/bin/time -o config.json echo x`,
      `/usr/bin/time -o .claude/settings.json echo x`,
      `script -q ${store} echo x`,
      `script -a ${store}`,
      `script -c 'echo x' ${store}`,
      `script -O ${store} -c 'echo x'`,
      `script --log-out=${store}`,
      `script --log-o=${store}`,
      `script --timin ${store} out.txt`,
      `script -qO${store} -c 'echo x'`,
      `script -t ${store}`,
      `script -t${store} out.txt`,
      // The value of `-t` or of a long name cut short is not taken for the file of the session, which would leave this word as a command.
      `script -t 0 ${store}`,
      `script --log-o out.log ${store}`,
      `bwrap --bind ${state} /s cp x /s/config.json`,
      `proot -b ${state}:/s cp x /s/config.json`,
    ])
  })

  it('does not hide the command behind it', () => {
    const { store } = ask
    refuses([
      `/usr/bin/time -o out.txt sed -i s/a/b/ ${store}`,
      `/usr/bin/time -f x sed -i s/a/b/ ${store}`,
      `/usr/bin/time -ao out.txt sed -i s/a/b/ ${store}`,
      `script -q out.txt sed -i s/a/b/ ${store}`,
      `script -qc 'rm ${store}' out.txt`,
      `script -qc'rm ${store}' out.txt`,
      `script --comm 'rm ${store}' out.txt`,
      `script -Ologc/x -qc 'rm ${store}' out.txt`,
      `script -Bsrc/x.log -qec 'rm ${store}'`,
      `script -tc.x -qc 'rm ${store}' out.txt`,
      `script -c 'echo x' -qc 'rm ${store}' out.txt`,
      `script -qc 'echo x' -qc'rm ${store}' out.txt`,
      `script --comm='echo x' --comm='rm ${store}' out.txt`,
      `su -lc 'echo x' -c 'rm ${store}' someone`,
      `script --comm='rm ${store}' out.txt`,
      `script -t 0 out.txt rm ${store}`,
      `/usr/bin/time -lo out.txt rm ${store}`,
    ])
  })

  it('goes through where no guarded file is named', () => {
    const { store } = ask
    for (const line of [
      '/usr/bin/time -o out.txt echo x',
      '/usr/bin/time -p echo x',
      'time npm test',
      'script -q out.txt echo x',
      'script -q -t 0 out.txt echo x',
      `script -qefc 'npm test' out.txt`,
      `script -Ologc/x -qc 'cat ${store}' out.txt`,
      `script -q out.txt cat ${store}`,
      `/usr/bin/time -o out.txt cat ${store}`,
      'xargs -a files.txt wc -l',
      'xargs -afiles.txt wc -l',
      'xargs --arg-file=files.txt rm',
      'xargs -n 1 echo',
      'env -i PATH=/usr/bin ls',
      'timeout 5 npm test',
      'nice -n 10 npm run build',
      'bwrap --ro-bind / / ls',
      'stdbuf -oL npm test',
      'env FOO=/tmp/x node a.ts',
      'sudo -u alice ls',
    ]) assert.ok(!ask.refused(line), line)
  })

  it('is judged as written under each name of the program', () => {
    const { store } = ask
    refuses([
      `gtime -o ${store} echo x`,
      `gtime -vo ${store} echo x`,
      `gtime --output=${store} echo x`,
      `su-rs -c 'rm ${store}' someone`,
    ])
  })

  it('is read behind the string that `env` splits, under each of its names', () => {
    const { store } = ask
    for (const name of ['env', 'genv', 'gnuenv', 'uenv']) {
      refuses([`${name} -S bash -c 'rm ${store}'`, `${name} -Sbash -c 'rm ${store}'`, `${name} -S 'bash -c' 'rm ${store}'`, `${name} --split-string=bash -c 'rm ${store}'`, `${name} -S 'A=b bash' -c 'rm ${store}'`, `${name} -S rm ${store}`, `${name} -S 'rm ${store}'`])
      for (const line of [`${name} -S bash -c 'rm out.txt'`, `${name} -S 'cat -n' ${store}`, `${name} -S echo 'rm ${store}'`, `${name} -S 'node --test' "it's"`]) assert.ok(!ask.refused(line), line)
    }
  })

  it('is judged as written where an option makes the words behind it files that the program writes', () => {
    const { store, state } = ask
    refuses([
      `sudo -e ${store}`,
      `sudo -ke ${store}`,
      `sudo --edit ${store}`,
      `sudo --ed ${store}`,
      `sudo -u alice -e ${store}`,
      `sudo-rs -e ${store}`,
      `sudoedit ${store}`,
      'sudo -e .claude/settings.json',
      `busybox --install -s ${state}`,
    ])
    for (const line of ['sudo -e notes.txt', 'sudoedit notes.txt', `sudo -E cat ${store}`, `sudo -l cat ${store}`, 'busybox --install -s bin']) assert.ok(!ask.refused(line), line)
  })

  it('is the program that a multi-call program is told to be', () => {
    const { store } = ask
    for (const name of ['coreutils', 'gcoreutils', 'uutils', '/usr/bin/coreutils']) {
      refuses([`${name} --coreutils-prog=rm ${store}`, `${name} --coreutils-prog-shebang=rm a.sh ${store}`, `${name} rm ${store}`, `${name} --coreutils-prog=cp out.txt ${store}`, `${name} --coreutils-prog=dd of=${store}`, `${name} --coreutils-prog=env -S 'rm ${store}'`, `sudo ${name} --coreutils-prog=rm ${store}`, `bash -c '${name} --coreutils-prog=rm ${store}'`])
      for (const line of [`${name} --coreutils-prog=rm out.txt`, `${name} --coreutils-prog=cat ${store}`, `${name} --coreutils-prog=echo 'rm ${store}'`, `${name} rm out.txt`, `${name} --help`]) assert.ok(!ask.refused(line), line)
    }
    // Read as the program itself, not as a word behind a program the guard does not know.
    refuses([`coreutils sort -o ${store}`, `coreutils --coreutils-prog=sort -o ${store}`])
    assert.ok(!ask.refused(`coreutils echo rm ${store}`))
    // The word behind the form for a script is the script's name, whatever it says.
    refuses(['echo', 'cat', '-u', 'a.sh'].map((script) => `coreutils --coreutils-prog-shebang=env ${script} rm ${store}`))
    refuses([`coreutils --coreutils-prog-shebang=nice -n rm ${store}`, `coreutils --coreutils-prog=env -u A rm ${store}`])
    // Every word keeps its place, since the places say which words the shell fills in.
    const wordsOf = (...words: string[]): readonly string[] => asNamedProgram({ words, redirects: [], filled: [3] }).words
    assert.deepEqual(wordsOf('coreutils', '--coreutils-prog-shebang=env', 'a.sh', '$x'), ['coreutils', 'coreutils', 'env', '$x'])
    assert.deepEqual(wordsOf('coreutils', '--coreutils-prog=env', '-i', '$x'), ['coreutils', 'env', '-i', '$x'])
    assert.deepEqual(wordsOf('coreutils', '--coreutils-prog-shebang=env'), ['coreutils', 'env'])
    assert.deepEqual(wordsOf('frobnicate', '--coreutils-prog-shebang=env', 'a.sh'), ['frobnicate', '--coreutils-prog-shebang=env', 'a.sh'])
    for (const line of ['coreutils --coreutils-prog-shebang=rm', `coreutils --coreutils-prog-shebang=cat a.sh ${store}`, `coreutils --coreutils-prog-shebang=env rm echo ${store}`, `coreutils --coreutils-prog=env echo rm ${store}`]) assert.ok(!ask.refused(line), line)
    // The option tells which program to be only to the program that holds them.
    for (const line of ['--coreutils-prog=rm out.txt', 'frobnicate --coreutils-prog=rm out.txt']) assert.ok(!ask.refused(line), line)
    // Another program is not taken for one that holds them: given a file of the store, it is refused only as one that is not known to only read.
    assert.equal(ask.reason(`frobnicate --coreutils-prog=rm ${store}`), UNKNOWN_READER_REASON)
  })

  it('is the program behind a link whose name selects what runs in front of it', () => {
    const { store } = ask
    const fronts = ['setuidgid alice', 'envuidgid alice', 'envdir vars','pgrphack', 'setlock -n lock', 'softlimit -m 100', 'softlimit -m100 -o 8', 'busybox setuidgid alice']
    for (const front of fronts) {
      refuses([`${front} sed -i s/a/b/ ${store}`, `${front} cp out.txt ${store}`])
      for (const line of [`${front} sed -i s/a/b/ notes.txt`, `${front} cat ${store}`, `${front} echo 'rm ${store}'`]) assert.ok(!ask.refused(line), line)
    }
    for (const letter of ['a', 'c', 'd', 'f', 'l', 'm', 'o', 'p', 'r', 's', 't']) refuses([`softlimit -${letter} 8 sed -i s/a/b/ ${store}`])
  })

  it('is read behind the long options of `sudo` that take a value, and behind letters that end in one', () => {
    const { store } = ask
    const valued = ['--user alice', '--us alice', '--group staff', '--host web', '--chdir /tmp', '--chroot /srv', '--close-from 3', '--command-timeout 5', '--other-user alice', '--prompt word', '--role r', '--type t', '--login-class c', '--auth-type a', '-r r', '-t t', '-U alice', '-nu alice', '-Eg staff']
    for (const option of valued) {
      refuses([`sudo ${option} --edit ${store}`, `sudo ${option} sed -i s/a/b/ ${store}`])
      for (const line of [`sudo ${option} --edit notes.txt`, `sudo ${option} cat ${store}`]) assert.ok(!ask.refused(line), line)
    }
    refuses([`sudo --login sed -i s/a/b/ ${store}`, `sudo --user=alice --edit ${store}`, `sudo -ualice sed -i s/a/b/ ${store}`, `sudo --preserve-env sed -i s/a/b/ ${store}`, `sudo -- sed -i s/a/b/ ${store}`])
    // The letters are those of `sudo`: the same letter takes no value in another program.
    refuses([`command -p sed -i s/a/b/ ${store}`])
  })

  it('is judged in both readings of an option that takes a value on one system and none on another', () => {
    const { store } = ask
    refuses([
      `script -F ${store} out.txt`,
      `script -F${store} out.txt`,
      `script -qF ${store} out.txt`,
      `script -F out.fifo ${store}`,
      `script -F out.fifo out.txt rm ${store}`,
      // Read with a value, the word behind it is the file of the session, and the next one is the program that runs.
      `script -F out.txt cat ${store}`,
    ])
    for (const line of ['script -F out.fifo out.txt echo x', `script -F out.fifo out.txt cat ${store}`, 'script -qF out.txt', 'script -t -q out.txt']) assert.ok(!ask.refused(line), line)
  })

  it('takes the rest of a word for the value of a letter that takes one, not for a command', () => {
    assert.deepEqual(commandStrings(['-Ologc/x', '-qc', 'npm test', 'out.txt']), ['npm test'])
  })
})
