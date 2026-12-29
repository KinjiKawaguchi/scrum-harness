import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isUnreadable, SHELLS, WRAPPERS } from '../src/hooks/command-reach.ts'
import { NAMES_OUTPUT } from '../src/hooks/download-outputs.ts'
import { HANDS_OVER as TABLE } from '../src/hooks/hand-over-table.ts'
import { LINE_EDITORS } from '../src/hooks/editor-lines.ts'
import { TAKERS } from '../src/hooks/folders-taken.ts'
import { UNPACKS } from '../src/hooks/output-options.ts'
import { IN_FRONT, SSH_LIKE, STARTS_WHERE_ALONE } from '../src/hooks/shell-starters.ts'
import { MULTIPLEXERS, TYPES_BEHIND, TYPES_ITS_INPUT } from '../src/hooks/typed-lines.ts'
import { TRANSFER_PROGRAMS } from '../src/hooks/transfer-lines.ts'
import { GIT_WRITES, UNPACKERS } from '../src/hooks/unpacks.ts'

const BIN = readFileSync(new URL('../bin/scrum', import.meta.url), 'utf8')
const patternOf = (name: string): string => (new RegExp(`^${name}='(.*)'$`, 'm').exec(BIN) as RegExpExecArray)[1] as string
const PATTERN = patternOf('RUNS_LINES')
const WRITES_UNNAMED = patternOf('WRITES_UNNAMED')
const TAKES_FOLDERS = patternOf('TAKES_FOLDERS')
const HANDS_OVER = patternOf('HANDS_OVER')

/** The commands that a pattern of bin/scrum does not find, as the hook is given them: one grep for all of them. */
function notFound(commands: readonly string[], pattern = PATTERN): readonly string[] {
  const { stdout } = spawnSync('grep', ['-Eiv', pattern], { input: `${commands.map((command) => JSON.stringify(command).slice(1, -1)).join('\n')}\n`, encoding: 'utf8' })
  return stdout.split('\n').filter((line) => line !== '')
}

describe('the names that bin/scrum asks node about', () => {
  const names = [...SHELLS, ...WRAPPERS.keys(), ...LINE_EDITORS, ...IN_FRONT.keys(), ...SSH_LIKE, ...STARTS_WHERE_ALONE, ...MULTIPLEXERS, ...TYPES_BEHIND.keys(), ...TYPES_ITS_INPUT, ...['emacs', 'ed', 'vim', 'nvim', 'vi', 'ex', 'osascript', 'su', 'runuser', 'newgrp', 'sg', 'pkexec', 'gchroot', 'gnuchroot', 'uchroot', 'script', 'at', 'batch', 'crontab', 'parallel', 'fd', 'fdfind', 'python3.12', 'node', 'nodejs', 'ruby', 'perl', 'php', 'deno', 'bun', 'lua', 'Rscript', 'source', 'eval', 'alias', 'coproc', 'trap', 'autoload', 'login', 'systemd-run', 'watch', 'entr', 'expect', 'gdb', 'lldb', 'env_parallel', 'parset', 'sem', 'gxargs', 'awk', 'gawk', 'mawk', 'docker', 'podman', 'kubectl', 'nix', 'nix-shell', 'poetry', 'pipenv', 'npx', 'pnpx', 'pnx', 'uvx', 'dlx', 'mise', 'npm x', 'npm exec', 'npm -w a x', 'npm explore', 'npm -c a', 'npm -yc a', 'npm init a --call=b', 'npm init a --call b', 'npm\tx']]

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

const inEachPlace = (name: string): readonly string[] => [name, `ls; ${name} x`, `ls\n${name}\tx`, `ls|${name}`, `(${name})`, `/usr/bin/${name} x`, `./${name} x`, `"${name}" x`, `'${name}' x`, `x ${name.toUpperCase()} y`]

describe('the names that bin/scrum asks node about because they write files that a line does not name', () => {
  const ofGit = [...GIT_WRITES]

  it('hold every tool of the guard\'s lists, wherever it stands in a line, by its path, and in capital letters', () => {
    assert.ok(UNPACKERS.length > 30 && ofGit.length > 12)
    assert.deepEqual(notFound([...UNPACKERS, 'ptar5.34', 'bsdtar-3.5', 'wget2', ...[...NAMES_OUTPUT.keys()].filter((name) => !['curl', 'gh', 'rclone'].includes(name))].flatMap(inEachPlace), WRITES_UNNAMED), [])
    assert.deepEqual(notFound([...UNPACKS].flatMap((name) => [`pypy -m ${name} -e a b`, `pypy -m${name} -e a b`]), WRITES_UNNAMED), [])
  })

  it('hold every command of git that puts files in a worktree, whatever stands between', () => {
    assert.deepEqual(notFound(ofGit.flatMap((name) => [`git ${name}`, `git ${name} x`, `git\t${name}\tx`, `ls\ngit  ${name}\nls`, `/usr/bin/git --no-pager ${name}`, `git -P "${name}"`, `git --git-dir a '${name}' x`, `(git ${name})`, `git ${name}; ls`, `GIT ${name}`]), WRITES_UNNAMED), [])
    assert.deepEqual(notFound(['git config core.worktree x'], WRITES_UNNAMED), [])
  })

  it('hold every download of gh, whatever stands between', () => {
    const lines = ['release', 'run'].flatMap((group) => [`gh ${group} download`, `gh ${group} download 1`, `gh\t${group}\tdownload\tx`, `ls\ngh  ${group} download\nls`, `/usr/bin/gh ${group} -R a/b download`, `gh "${group}" "download"`, `(gh ${group} download)`, `gh ${group} download; ls`, `GH ${group} download`])
    assert.deepEqual(notFound(lines, WRITES_UNNAMED), [])
  })

  it('leave ordinary lines alone', () => {
    const lines = ['curl https://h/a', 'git clone https://h/a', 'python3 -m http.server', 'cat src/http.ts', 'ls -la', 'pnpm test', 'git status', 'git push origin main', 'git add .', 'git commit -m "fix: a thing"', 'git log --oneline', 'git diff --stat', 'git fetch', 'git log --cherry-pick a', 'ls a.tar b.zip', 'cat fix.patch', 'ls out/a.jar', 'gh pr checkout 5', 'gh run list', 'gh release view v1', 'gh run view 1 --log', 'npm run download','cat .gitignore','grep -rn dispatch src', 'mkdir -p a/b', 'ls clean']
    assert.deepEqual(notFound(lines, WRITES_UNNAMED), lines.map((line) => JSON.stringify(line).slice(1, -1)))
  })
})

describe('the names that bin/scrum asks node about because they take a folder away', () => {
  it('hold every tool of the guard\'s list, wherever it stands in a line, by its path, and in capital letters', () => {
    assert.ok(TAKERS.length > 15)
    // `tar` takes files away too, and is asked about for what it writes.
    assert.deepEqual(notFound([...TAKERS].filter((name) => !/tar$|^star$|^7z|^git$|install$/.test(name)).flatMap(inEachPlace), TAKES_FOLDERS), [])
    assert.deepEqual(notFound(TAKERS.filter((name) => !/^git$|install$/.test(name)).flatMap(inEachPlace), `${TAKES_FOLDERS}|${WRITES_UNNAMED}`), [])
    assert.deepEqual(notFound(['install -d -m 0 a', 'ginstall -m 0 -d a', 'install --directory a', 'install -m 0 -vd a', 'ls\ninstall\t-d\ta', 'git worktree remove a', 'git -C a worktree\tremove a', 'git rm -r a', 'git mv a b'], TAKES_FOLDERS), [])
    assert.deepEqual(notFound(['find a -delete', 'find -delete;ls'], TAKES_FOLDERS), [])
  })

  it('leave ordinary lines alone', () => {
    const lines = ['ls -la', 'pnpm test', 'npm run format', 'npm install --save-dev a', 'pnpm install', 'brew install a-d', 'git worktree add a', 'git worktree list', 'git push origin main', 'mkdir -p a/b', 'cp a b', 'cat perm.txt', 'ls a.zip', 'find . -name a', 'docker run --rm a', 'gh pr view 12']
    assert.deepEqual(notFound(lines, TAKES_FOLDERS), lines)
  })
})

describe('the names that bin/scrum asks node about because they hand files to another machine', () => {
  // `diff` is not asked about by its name: `git diff` is ordinary work, and `diff` only reads what it is given, which is judged where a folder of keys is guarded,
  // and there node is asked about every command.
  const names = [...TABLE.keys(), ...TRANSFER_PROGRAMS.keys()].filter((name) => name !== 'diff')

  it('leave out only a program that does no more than read', () => assert.ok(TABLE.get('diff')?.every((rule) => rule.onlyReads === true)))

  it('hold every program of the table, wherever it stands in a line, by its path, and in capital letters', () => {
    assert.ok(names.length > 50)
    assert.deepEqual(notFound(names.flatMap((name) => [name, `ls; ${name} x`, `ls\n${name}\tx`, `ls|${name}`, `(${name})`, `/usr/bin/${name} x`, `"${name}" x`, `'${name}' x`, `x ${name.toUpperCase()} y`]), `${PATTERN}|${HANDS_OVER}`), [])
  })

  it('are asked about while the team keeps its agents from the files of the harness', () => assert.match(BIN, /\[ "\$selfline" = 1 \] && lines="[^"]*\$HANDS_OVER/))

  it('leave ordinary lines alone', () => {
    const lines = ['ls -la', 'pnpm test', 'git status', 'grep -rn action src', 'cat src/server.ts', 'ls packs', 'mkdir -p a/b', 'gh pr view 12', 'node a.js', 'cat .serverless', 'ls my-container', 'echo observed', 'git diff --stat']
    assert.deepEqual(notFound(lines, HANDS_OVER), lines)
  })
})
