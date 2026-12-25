import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isUnreadable, SHELLS, WRAPPERS } from '../src/hooks/command-reach.ts'
import { LINE_EDITORS } from '../src/hooks/editor-lines.ts'
import { IN_FRONT, SSH_LIKE, STARTS_WHERE_ALONE } from '../src/hooks/shell-starters.ts'
import { MULTIPLEXERS, TYPES_BEHIND, TYPES_ITS_INPUT } from '../src/hooks/typed-lines.ts'

const PATTERN = (/^RUNS_LINES='(.*)'$/m.exec(readFileSync(new URL('../bin/scrum', import.meta.url), 'utf8')) as RegExpExecArray)[1] as string

/** The commands that the pattern of bin/scrum does not find, as the hook is given them: one grep for all of them. */
function notFound(commands: readonly string[]): readonly string[] {
  const { stdout } = spawnSync('grep', ['-Eiv', PATTERN], { input: `${commands.map((command) => JSON.stringify(command).slice(1, -1)).join('\n')}\n`, encoding: 'utf8' })
  return stdout.split('\n').filter((line) => line !== '')
}

describe('the names that bin/scrum asks node about', () => {
  const names = [...SHELLS, ...WRAPPERS.keys(), ...LINE_EDITORS, ...IN_FRONT.keys(), ...SSH_LIKE, ...STARTS_WHERE_ALONE, ...MULTIPLEXERS, ...TYPES_BEHIND.keys(), ...TYPES_ITS_INPUT, ...['emacs', 'vim', 'nvim', 'vi', 'ex', 'osascript', 'su', 'runuser', 'newgrp', 'sg', 'pkexec', 'gchroot', 'gnuchroot', 'uchroot', 'script', 'at', 'batch', 'crontab', 'parallel', 'python3.12', 'node', 'nodejs', 'ruby', 'perl', 'php', 'deno', 'bun', 'lua', 'Rscript', 'source', 'eval', 'alias', 'coproc', 'trap', 'autoload', 'login', 'systemd-run', 'watch', 'entr', 'expect', 'gdb', 'lldb', 'env_parallel', 'parset', 'sem', 'gxargs', 'awk', 'gawk', 'mawk', 'docker', 'podman', 'kubectl', 'nix', 'nix-shell', 'poetry', 'pipenv', 'npx', 'pnpx', 'uvx', 'dlx']]

  it('hold every program of the guard\'s lists, wherever it stands in a line, by its path, and in capital letters', () => {
    assert.ok(names.length > 120)
    assert.deepEqual(notFound(names.flatMap((name) => [name, `ls; ${name} x`, `ls\n${name}\tx`, `ls|${name}`, `(${name})`, `/usr/bin/${name} x`, `"${name}" x`, `'${name}' x`, `x ${name.toUpperCase()} y`])), [])
  })

  it('hold the lines that the reader refuses to every session with no other word that says so', () => {
    const lines = ['cat x | mytool a sh', '. x', '. "x"', '"." x', "'.' x", '.\tx', '. >a x', '.>a x', '. <a x', 'ls;. x', 'command . x', 'if ls; then . x; fi', 'x . <(ls)', 'BASH_ENV=x ls', 'A+=b ls', 'git -c a.b=c log', 'git --template /x init', 'tar --to-command x', 'tar --use-compress-program=x', 'tar --checkpoint-action=x', 'rsync --rsh=x', 'ls\nA=b ls', 'ls >>& b', 'cat <&! b', 'ls 2>&1#b', 'ls\n=ls', 'git --exec-path=/x log', 'rg --pre x y', 'sort --compress-program=x y', 'find a -exec ls', 'find a -execdir ls', 'find a -ok ls', 'find a -okdir ls', '=ls x', 'ls >(cat)', 'cat | #', 'case a in (#i)a) ls;; esac', 'echo a >>! b', 'echo a >&| b', 'ls a(.)', 'ls a(e:ls:)', 'ls a/b(.e{ls})', 'ls a(+ls)', 'echo a\r#b']
    assert.deepEqual(notFound(lines), [])
    assert.ok(['cat x | mytool a sh', '. <(ls)', 'rg --pre sh x y'].every(isUnreadable))
  })

  it('leave ordinary lines alone', () => {
    const lines = ['ls -la', 'pnpm test', 'git push origin main', 'git stash', 'git add .', 'ls . | head', 'ls .; ls', '(ls .)', 'ls .\nls', 'ls ../a ./b', 'cat a.txt', 'gh pr view 12 --json title', 'mkdir -p a/b', 'grep -rn flash src', 'echo done.', 'git commit -m "fix(hooks): a thing"', 'ls 2>&1 | head -5', 'cat a > b 2>&1', 'wc -l a']
    assert.equal(notFound(lines).length, lines.length)
  })
})
