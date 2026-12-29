import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configPath } from '../src/config.ts'
import { selfGuardReason, type GuardScope } from '../src/hooks/self-guard.ts'
import { paths, type Paths } from '../src/store.ts'

/** A store, a key folder and a worktree of their own. */
function setup(): { readonly refused: (command: string) => boolean; readonly store: string; readonly key: string; readonly project: string } {
  const root = mkdtempSync(join(tmpdir(), 'scrum-shell-input-'))
  const p: Paths = paths(join(root, 'state'))
  const keys = join(root, 'keys')
  const work = join(root, 'work')
  for (const folder of [p.dir, keys, join(work, '.claude')]) mkdirSync(folder, { recursive: true })
  const scope: GuardScope = { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] }, refusesUnknownTargets: true, project: { root: work, files: [join(work, '.claude')] } }
  return {
    refused: (command) => selfGuardReason({ tool_name: 'Bash', tool_input: { command }, cwd: work }, p, scope) !== null,
    store: configPath(p.dir),
    key: join(keys, 'worker.key'),
    project: join(work, 'config.json'),
  }
}

/** Each way in which a line can give a shell the text of its commands on its input. */
const WAYS: readonly (readonly [string, (text: string) => string])[] = [
  ['echo into a pipe', (text) => `echo '${text}' | sh`],
  ['echo into bash -s', (text) => `echo '${text}' | bash -s`],
  ['echo into zsh', (text) => `echo '${text}' | zsh`],
  ['echo into dash', (text) => `echo '${text}' | dash`],
  ['printf into a pipe', (text) => `printf '${text}' | sh`],
  ['printf with a format', (text) => `printf '%s\\n' '${text}' | sh`],
  ['echo behind sudo', (text) => `echo '${text}' | sudo sh`],
  ['echo behind env', (text) => `echo '${text}' | env sh`],
  ['echo behind nohup and -s', (text) => `echo '${text}' | nohup sh -s`],
  ['a here-string', (text) => `bash <<< '${text}'`],
  ['a here-document', (text) => `bash <<EOF\n${text}\nEOF`],
  ['a here-document of cat in a pipe', (text) => `cat <<EOF | sh\n${text}\nEOF`],
  ['a process substitution', (text) => `sh < <(echo '${text}')`],
  ['a command after a folder change', (text) => `cd /tmp && echo '${text}' | sh`],
  ['a command in a group', (text) => `{ echo '${text}'; } | sh`],
  ['a pipe through tee', (text) => `echo '${text}' | tee /tmp/copy | sh`],
  ['a shell in a shell', (text) => `echo "echo '${text}' | sh" | sh`],
]

describe('the commands a shell is given on its input', () => {
  const { refused, store, key, project } = setup()
  /** The texts, with the answer that the guard gives them as the string of `sh -c`. */
  const texts = [`rm ${store}`, `echo x > ${store}`, `cat ${key}`, `cp ${key} /tmp/x`, `ls ${project}`, `ls /tmp`, `echo hello`, `echo x > ${project}`]

  for (const text of texts) {
    for (const [way, line] of WAYS) {
      it(`is judged as the string of the shell is: ${way}: ${text.replace(/\/[^ ]*\//g, '.../')}`, () => {
        assert.equal(refused(line(text)), refused(`sh -c '${text}'`), line(text))
      })
    }
  }

  it('refuses a line that gives the shell the text of a command on a guarded file, for each way, in the harness store and in keys', () => {
    for (const [way, line] of WAYS) {
      assert.ok(refused(line(`rm ${store}`)), `store: ${way}`)
      assert.ok(refused(line(`cat ${key}`)), `key: ${way}`)
    }
  })

  it('lets through a line that gives the shell commands that name no guarded file', () => {
    for (const [way, line] of WAYS) {
      for (const text of [`ls /tmp`, `echo hello`, `echo x > ${project}`, `ls ${project}`]) assert.equal(refused(line(text)), false, `${way}: ${text}`)
    }
  })

  it('refuses a shell that is given more than the line shows, in a line that names a guarded file', () => {
    for (const line of [
      `cat ${store} | sh`,
      `cat ${key} | sh`,
      `git show ${key} | bash -s`,
      `sh < ${key}`,
      `bash < ${store}`,
      `sh < <(git show ${key})`,
      `{ git show ${key}; } | sh`,
      `echo ls | git show ${key} | sh`,
      `echo hi; sh < <(git show ${key})`,
    ]) assert.ok(refused(line), line)
  })

  it('refuses a shell that is given more than the line shows when the line only names a guarded file, which is no fault by itself', () => {
    for (const named of [`true # ${key}`, `echo ${store} > /dev/null`]) {
      assert.equal(refused(named), false, named)
      for (const rest of ['git log | sh', 'echo ls | git log | sh', 'echo ls; sh < <(git log)', 'sh < script.txt']) assert.ok(refused(`${named}\n${rest}`), `${named}\n${rest}`)
      for (const rest of ['echo ls | sh', 'echo ls | cat | sh', 'sh < <(echo ls)', 'bash <<< "echo hi"']) assert.equal(refused(`${named}\n${rest}`), false, `${named}\n${rest}`)
    }
  })

  it('refuses a text that the shell expands when it runs it, in a line that names a guarded file', () => {
    for (const line of [
      `for f in ${key}; do echo "cat $f"; done | sh`,
      `x=${key}; echo "cat $x" | sh`,
      `echo "cat $(echo ${key})" | sh`,
      `echo 'cat '\`echo ${store}\` | sh`,
    ]) assert.ok(refused(line), line)
  })

  it('lets through a shell that is given more than the line shows, where the line names no guarded file', () => {
    for (const line of ['git log | sh', 'cat script.txt | sh', 'sh < script.txt', 'sh < <(git log)', 'curl https://example.com/install | sh', 'echo hello | sh -c cat']) assert.equal(refused(line), false, line)
  })

  it('leaves the text that another program is given alone', () => {
    for (const line of [`echo 'rm ${store}' | cat`, `echo 'rm ${store}' | wc -c`, `printf '%s' 'cat ${key}' | grep cat`, `cat <<EOF | tr a b\nls ${store}\nEOF`]) assert.equal(refused(line), false, line)
  })

  it('refuses a text too long to judge', () => {
    assert.ok(refused(`echo '${'ls /tmp; '.repeat(20_000)}rm ${store}' | sh`))
  })

  it('refuses a text in a shell in a shell in a shell', () => {
    const nested = (depth: number, text: string): string => (depth === 0 ? text : `echo "${nested(depth - 1, text).replaceAll('"', '\\"')}" | sh`)
    assert.ok(refused(nested(3, `rm ${store}`)))
  })
})
