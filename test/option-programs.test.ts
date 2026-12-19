import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { gitCommandLines } from '../src/hooks/git-commands.ts'
import { guardedWordsIn, optionCommandLines, optionValues } from '../src/hooks/option-programs.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-options-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => guarded(command) !== null || isUnreadable(command)
const RUN = '\u0073crum runtime'

/** A command line that hands a command to a program in an option or a word of the program's own; each is refused when the command is the guarded one. */
const HANDS_ON: readonly string[] = [
  `tar --to-command='${RUN}' -xf x.tar`, `tar -I '${RUN}' -cf x.tar y`, `tar -I'${RUN}' -cf x.tar y`, `tar --use-compress-program='${RUN}' -cf x.tar y`, `tar --use-compress-program '${RUN}' -cf x.tar y`,
  `tar --checkpoint=1 --checkpoint-action=exec='${RUN}' -cf x.tar y`, `tar -cf x.tar y --rsh-command='${RUN}'`, `tar -cf x.tar y --info-script='${RUN}'`, `tar -cMF '${RUN}' -f x.tar y`,
  `rsync -e '${RUN}' a b:c`, `rsync --rsh='${RUN}' a b:c`, `rsync -avze '${RUN}' a b:c`, `rsync --rsync-path='${RUN}' a b:c`,
  `ssh -o ProxyCommand='${RUN}' host`, `ssh -oProxyCommand='${RUN}' host`, `ssh -o 'ProxyCommand ${RUN}' host`, `ssh -o LocalCommand='${RUN}' -o PermitLocalCommand=yes host`,
  `ssh -o KnownHostsCommand='${RUN}' host`, `ssh -o RemoteCommand='${RUN}' host`, `ssh host '${RUN}'`, `ssh -p 22 -i key host ${RUN}`, `scp -o ProxyCommand='${RUN}' a b:c`, `sftp -o ProxyCommand='${RUN}' host`,
  `scp -S '${RUN}' a b:c`, `sftp -S '${RUN}' host`, `fc -e '${RUN}'`, `make SHELL='${RUN}'`, `gmake SHELL='${RUN}' all`,
  `vim -c '!${RUN}'`, `vi -c '!${RUN}' x`, `ex -c '!${RUN}' x`, `nvim --cmd '!${RUN}'`, `vim '+!${RUN}'`, `emacs --eval '(shell-command "${RUN}")'`,
  `awk 'BEGIN{system("${RUN}")}'`, `gawk 'BEGIN{system("${RUN}")}'`, `sed 'e ${RUN}' x`, `sed -n '1e ${RUN}' x`, `perl -e 'system("${RUN}")'`, `ruby -e 'system("${RUN}")'`,
  `python3 -c 'import os; os.system("${RUN}")'`, `node -e 'require("child_process").execSync("${RUN}")'`, `php -r 'system("${RUN}");'`, `lua -e 'os.execute("${RUN}")'`,
  `osascript -e 'do shell script "${RUN}"'`, `expect -c 'spawn ${RUN}'`, `gdb -batch -ex 'shell ${RUN}'`, `lldb -o '${RUN}'`, `sqlite3 x.db '.shell ${RUN}'`, `psql -c '\\! ${RUN}'`, `mysql -e '\\! ${RUN}'`,
  `tmux new-window '${RUN}'`, `tmux send-keys '${RUN}' Enter`, `tmux run-shell '${RUN}'`, `tmux run '${RUN}'`, `screen -X stuff '${RUN}'`,
  `gh alias set x '!${RUN}'`, `gh alias set --shell x '${RUN}'`,
  `git submodule foreach '${RUN}'`, `git submodule foreach --recursive '${RUN}'`, `git bisect run ${RUN}`, `git bisect run tar --to-command='${RUN}' -xf x.tar`, `git rebase -x '${RUN}' main`, `git rebase --exec '${RUN}' main`, `git rebase --exec='${RUN}' main`,
  `git filter-branch --tree-filter '${RUN}' HEAD`, `git filter-branch --env-filter '${RUN}' HEAD`, `git filter-branch --index-filter '${RUN}' HEAD`, `git filter-branch --msg-filter '${RUN}' HEAD`,
  `git difftool --extcmd='${RUN}'`, `git difftool -x '${RUN}'`, `git fetch --upload-pack='${RUN}' origin`, `git pull --upload-pack='${RUN}' origin`, `git clone --upload-pack '${RUN}' x y`, `git clone -u '${RUN}' x y`,
  `git ls-remote --upload-pack='${RUN}' origin`, `git push --receive-pack='${RUN}' origin`, `git push --exec='${RUN}' origin`, `git archive --remote=x --exec='${RUN}' HEAD`,
  `git grep -O'${RUN}' x`, `git grep --open-files-in-pager='${RUN}' x`, `git send-email --smtp-server='${RUN}' x`,
  `git config core.pager '${RUN}'`, `git config sendemail.smtpServer '${RUN}'`, `git config --global core.editor '${RUN}'`, `git config alias.x '!${RUN}'`, `git config --global credential.helper '!${RUN}'`, `git -C . config core.sshCommand '${RUN}'`,
]

/** The same programs with what they are for: nothing in them is a command a guard keeps. */
const ORDINARY: readonly string[] = [
  `tar -xf x.tar`, `tar --to-command='cat' -xf x.tar`, `tar -I 'zstd -19' -cf x.tar.zst y`, `rsync -avz -e 'ssh -p 22' a b:c`, `rsync -e ssh a b:c`, `ssh host ls -l`, `ssh -p 22 -i key host`,
  `ssh -o ProxyCommand='ssh -W %h:%p jump' host`, `ssh -o StrictHostKeyChecking=no host uptime`, `scp -o BatchMode=yes a b:c`, `scp -S ssh a b:c`, `make all`, `make SHELL=/bin/sh all`, `make -f x -- all`,
  `vim x`, `vim -c 'set number' x`, `sed -n '1p' x`, `awk '{print $1}' x`, `perl -e 'print 1'`, `python3 x.py`, `python3 -c 'print(1)'`, `node -e 'console.log(1)'`, `node build.js`, `node scrum.js`,
  `node my-scrum-tool.js`, `python3 -m scrum_pkg`, `tmux ls`, `tmux send-keys 'ls' Enter`, `gh alias set x 'pr list'`, `gh pr list`,
  `git submodule update --init`, `git submodule foreach 'git pull'`, `git bisect run npm test`, `git rebase main`, `git rebase -x 'npm test' main`, `git filter-branch --tree-filter 'rm -f x' HEAD`,
  `git difftool -x 'meld'`, `git fetch --upload-pack='git-upload-pack' origin`, `git push origin main`, `git config user.name bob`, `git config alias.x '${RUN}'`, `git config core.pager less`, `git config alias.x 'status -s'`,
  `git grep -n x`, `git status`,
]

describe('the programs that are told to run a command in an option or a word of their own', () => {
  for (const row of HANDS_ON) {
    it(`is judged like the command it hands on: ${row.replace(/\n/g, ' ')}`, () => {
      assert.equal(isRefused(row), true)
    })
  }

  for (const row of ORDINARY) {
    it(`is not refused when it hands on nothing a guard keeps: ${row}`, () => {
      assert.equal(isRefused(row), false)
    })
  }

  it('reads the command of a wrapped program too', () => {
    for (const wrapper of ['sudo', 'env FOO=1', 'nohup', 'timeout 5', 'nice -n 5', 'xargs']) {
      assert.equal(isRefused(`${wrapper} tar --to-command='${RUN}' -xf x.tar`), true, wrapper)
      assert.equal(isRefused(`${wrapper} git rebase -x '${RUN}' main`), true, wrapper)
    }
  })

  it('reads a command nested in a shell string or in an option of another', () => {
    assert.equal(isRefused(`sh -c "tar --to-command='${RUN}' -xf x.tar"`), true)
    assert.equal(isRefused(`ssh -o ProxyCommand="ssh -o ProxyCommand='${RUN}' jump" host`), true)
    assert.equal(isRefused(`git rebase -x "git submodule foreach '${RUN}'" main`), true)
  })
})

describe('the parts the check is made of', () => {
  it('takes every value an option is given, in each of its spellings', () => {
    assert.deepEqual(optionValues(['--rsh', 'a', '--rsh=b', '-e', 'c', '-ed', '-avze', 'f'], ['--rsh', '-e']), ['a', 'b', 'c', 'd', 'f'])
    assert.deepEqual(optionValues(['-I', 'x', '--', '-I', 'y'], ['-I']), ['x'])
    assert.deepEqual(optionValues(['-I'], ['-I']), [])
  })

  it('finds the guarded program named as a word in a string of code, with the path it is named by, and not a name that only contains it', () => {
    const guardedSet = new Set(['scrum', 'scrum.sh', 'agency'])
    assert.deepEqual(guardedWordsIn(`system("${RUN}")`, guardedSet), [RUN])
    assert.deepEqual(guardedWordsIn(`x; /opt/tools/\u0073crum runtime; y`, guardedSet), ['/opt/tools/\u0073crum runtime'])
    assert.deepEqual(guardedWordsIn('scrum.js scrum_x my-scrum scrum-x agency2 xagency', guardedSet), [])
    assert.deepEqual(guardedWordsIn('a agency b', guardedSet), ['agency b'])
  })

  it('names the lines of ssh without its host and its options', () => {
    assert.deepEqual(optionCommandLines('ssh', ['-p', '22', 'host', 'ls', '-l'], new Set()), ['ls -l'])
    assert.deepEqual(optionCommandLines('ssh', ['host'], new Set()), [])
    assert.deepEqual(optionCommandLines('ssh', ['-o', 'ProxyCommand=a b', 'host'], new Set()), ['a b'])
  })

  it('names the lines of git by its subcommand, after the options that come before it', () => {
    assert.deepEqual(gitCommandLines(['-C', 'x', 'rebase', '-x', 'a b', 'main']), ['a b'])
    assert.deepEqual(gitCommandLines(['-c', 'core.pager=less', 'status']), ['less'])
    assert.deepEqual(gitCommandLines(['status', '-x', 'a b']), [])
    assert.deepEqual(gitCommandLines(['submodule', 'foreach', '--recursive', 'a', 'b']), ['--recursive a b'])
  })
})
