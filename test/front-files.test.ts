import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configPath } from '../src/config.ts'
import { commandStrings } from '../src/hooks/script-words.ts'
import { selfGuardReason, type GuardScope } from '../src/hooks/self-guard.ts'
import { paths, type Paths } from '../src/store.ts'

type Ask = { readonly refused: (command: string) => boolean; readonly store: string; readonly key: string; readonly keys: string; readonly state: string }

/** A store, a key folder and a worktree of their own. */
function asked(): Ask {
  const root = mkdtempSync(join(tmpdir(), 'scrum-front-'))
  const p: Paths = paths(join(root, 'state'))
  const keys = join(root, 'keys')
  const work = join(root, 'work')
  for (const folder of [p.dir, keys, join(work, '.claude')]) mkdirSync(folder, { recursive: true })
  const scope: GuardScope = { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true, project: { root: work, files: [join(work, '.claude')] } }
  return {
    refused: (command) => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, scope) !== null,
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
