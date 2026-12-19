import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allCommands, isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { TOO_DEEP } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

const R = 'scrum runtime < in.json'
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', tool_input: { command } }, paths(mkdtempSync(join(tmpdir(), 'scrum-hand-on-'))), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null })

describe('a command that hands another on', () => {
  it('is read through: find -exec of a shell, env -S, script -c, su -c, watch, parallel with its items', () => {
    for (const command of [`find . -maxdepth 0 -exec bash -c '${R}' \\;`, `find . -exec sh -c 'sh -c "${R}"' \\;`, `env -S '${R}'`, `env -i -S'${R}' true`, `env --split-string='${R}'`, `script -q -c '${R}' /dev/null`, `script --command '${R}' /dev/null`, `su alice -c '${R}'`, `su alice --command='${R}'`, `watch -n 1 '${R}'`, `watch -n 1 scrum runtime`, `parallel ::: '${R}'`, `parallel scrum ::: runtime`, `parallel -j 2 scrum ::: runtime`, `echo x | xargs bash -c '${R}'`, `echo in.json | xargs scrum runtime`, `find . -exec scrum runtime \\;`])
      assert.notEqual(guarded(command), null, command)
  })

  it('is marked unreadable when what it runs is in its input: a shell with no string and no script, and a program that takes its arguments from its input', () => {
    for (const command of [`printf '%s' '${R}' | sh`, `bash <<< '${R}'`, `echo '${R}' | sh -s`, `echo '${R}' | bash -`, `bash`, `sh <<EOF\n${R}\nEOF`, `printf runtime | xargs scrum`, `printf decide | xargs agency`, `printf x | xargs nc`, `echo x | xargs -n1 scrum`, `printf runtime | parallel scrum`, `printf '%s' '${R}' | parallel`]) {
      assert.equal(isUnreadable(command), true, command)
    }
  })

  it('is let through when it is plain: find -exec ls, xargs grep, a script file, a shell with a string, parallel with a command that is not guarded', () => {
    for (const command of ['find . -name "*.ts" -exec ls {} \\;', 'find . -exec grep -l x {} +', 'ls | xargs grep x', 'git ls-files | xargs wc -l', 'sh script.sh', 'bash ./run.sh --flag', "bash -lc 'ls'", "bash -c 'echo hi'", 'bash --version', 'env FOO=bar ls', 'env -i ls', 'watch -n 5 ls', 'parallel gzip ::: a b', 'parallel echo ::: 1 2', 'su alice -c ls', 'script -q out.txt', 'xargs scrum lint < list.txt', 'xargs scrum board take x', 'echo a | xargs -I{} echo {}'])
      assert.equal(isUnreadable(command), false, command)
    for (const command of ['find . -exec ls {} \\;', 'ls | xargs grep x', 'sh script.sh', "bash -lc 'ls'", 'watch -n 5 ls', 'parallel gzip ::: a b']) assert.equal(guarded(command), null, command)
  })

  it('goes no deeper than the reader reads: a hand-on inside hand-ons past the depth is marked unreadable', () => {
    const wrap = (text: string): string => `find . -exec bash -c ${JSON.stringify(text)} \\;`
    let line = R
    for (let times = 0; times < 6; times += 1) line = wrap(line)
    assert.equal(isUnreadable(line), true)
    assert.equal(allCommands(line).some((one) => one.words.includes(TOO_DEEP)), true)
  })
})
