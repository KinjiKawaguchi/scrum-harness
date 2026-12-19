import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-names-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => guarded(command) !== null || isUnreadable(command)
const RUN = '\u0073crum runtime'

/** Every configuration key of git that holds a program to run: one row each, so that a missing one is one row. */
const GIT_KEYS = [
  'core.pager', 'core.editor', 'core.sshCommand', 'core.fsmonitor', 'core.askPass', 'core.gitProxy', 'diff.external', 'sequence.editor', 'gpg.program', 'gpg.ssh.program', 'gpg.x509.program',
  'gpg.openpgp.program', 'pager.log', 'difftool.x.cmd', 'mergetool.x.cmd', 'diff.x.textconv', 'diff.x.command', 'filter.x.clean', 'filter.x.smudge', 'filter.x.process', 'merge.x.driver',
  'trailer.x.command', 'interactive.diffFilter', 'uploadpack.packObjectsHook',
]

/** Every variable that git, ssh, a pager or an editor reads as a program to run. */
const VARIABLES = [
  'BASH_ENV', 'ENV', 'PROMPT_COMMAND', 'PAGER', 'MANPAGER', 'GIT_PAGER', 'EDITOR', 'VISUAL', 'GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_EXTERNAL_DIFF',
  'GIT_PROXY_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'LESSOPEN', 'LESSCLOSE',
]

describe('the programs that git, ssh and a pager are told to run', () => {
  for (const key of GIT_KEYS) {
    it(`is judged like the program for the key ${key}`, () => {
      assert.equal(isRefused(`git -c ${key}='${RUN}' status`), true)
    })
  }

  for (const variable of VARIABLES) {
    it(`is refused when a line sets ${variable}`, () => {
      assert.equal(isRefused(`${variable}='${RUN}' git status`), true)
      assert.equal(isRefused(`export ${variable}=x`), true)
    })
  }

  it('lets through a key or a variable that only looks like one', () => {
    for (const command of ['git -c user.name=x -c merge.ff=false merge x', 'git -c gpg.format=ssh commit -m y', 'git -c interactive.singleKey=true add -p', 'GIT_AUTHOR_NAME=x git commit -m y', 'GIT_SSH_VARIANT=ssh git fetch'])
      assert.equal(isRefused(command), false, command)
  })
})

describe('a word that names a shell', () => {
  it('is read as a shell where a program of another is run, and not where it is an argument', () => {
    for (const command of [`mystery sh -c '${RUN}'`, `mystery --flag bash -c '${RUN}'`, `mystery /bin/zsh -c '${RUN}'`, 'mystery -x dash', 'mystery bash', 'mytool x bash -x', 'mytool x bash', 'mytool x /bin/sh', 'mytool x /usr/bin/env bash', 'mytool x ./sh -s', 'mytool x ./sh', 'mytool x build/bash -s', 'mytool build/bash', 'mytool ./sh',
      `printf '${RUN}' | strace -o x ./sh -s`,
      'strace -o out.txt sh -s', 'strace -o out.txt sh', 'systemd-run -p MemoryMax=1G sh -s', 'mytool x sh -s', 'mytool x sh', `printf '${RUN}' | strace -o out.txt sh -s`, `printf '${RUN}' | mytool x sh`])
      assert.equal(isRefused(command), true, command)
    for (const command of [`mytool -n 5 sh -c '${RUN}'`, `mytool build/bash -c '${RUN}'`, `mytool x y bash -lc '${RUN}'`, `mytool 5 zsh -ec '${RUN}'`]) assert.equal(isRefused(command), true, command)
    for (const command of ['chmod +x sh', 'cp x sh', 'mv a zsh', 'rm -f dash', 'install -m 755 tool bash', 'mytool 5 ../sh script.sh', 'mytool 5 sh script.sh'])
      assert.equal(isRefused(command), false, command)
  })
})

/** Programs that put another in front of a command, with what they take before it: each has the shell string run behind them judged as the command itself. */
const RUNNERS = [
  'chroot /jail', 'chroot --userspec=u:g /jail', 'chroot --userspec u:g /jail', 'nsenter -t 1 -m', 'nsenter --target 1 -m -u', 'nsenter -S 0 -G 0', 'unshare -R /r', 'unshare --propagation private -m', 'unshare -w /w -S 0',
  'setpriv --reuid 1000', 'setpriv --reuid 1000 --regid 1000 --clear-groups', 'setarch x86_64', 'setarch -R', 'runcon system_u:system_r:t', 'runcon -t unconfined_t', 'runcon -u u -r r -t t',
  'cpulimit -l 50 --', 'cpulimit -l 50', 'cpulimit -p 7 -l 10 --', 'chpst -u user', 'chpst -u user:group -e /env -n 5', 'chpst -/ /root -o 10', 'eatmydata', 'catchsegv', 'proot -r /root', 'proot -R /root -b /a:/b -w /',
  'bwrap --bind / /', 'bwrap --ro-bind /a /b --tmpfs /t --setenv K V', 'bwrap --unshare-all --chdir / --uid 0',
]

describe('a program that puts another in front of a command', () => {
  for (const runner of RUNNERS) {
    it(`is read through: ${runner}`, () => {
      assert.equal(isRefused(`${runner} sh -c '${RUN}'`), true, `${runner} sh -c`)
      assert.equal(isRefused(`${runner} ${RUN}`), true, `${runner} scrum runtime`)
      assert.equal(isRefused(`${runner} ls -l`), false, `${runner} ls -l`)
    })
  }
})

describe('the words a program that puts another in front of a command takes for itself', () => {
  it('are not the command, even when one names a program the guard keeps an agent from', () => {
    for (const command of [
      'chpst -u scrum runtime', 'chpst -U scrum runtime', 'chpst -/ scrum runtime', 'chpst -e scrum runtime', 'chroot scrum runtime', 'chroot --userspec scrum scrum runtime', 'chroot --groups scrum scrum runtime',
      'nsenter -t scrum runtime', 'nsenter --target scrum runtime', 'nsenter -S scrum -G scrum runtime', 'unshare --propagation scrum runtime', 'unshare -R scrum runtime', 'setpriv --reuid scrum runtime',
      'setpriv --groups scrum runtime', 'cpulimit -e scrum runtime', 'cpulimit --exe scrum runtime', 'cpulimit -l scrum runtime', 'proot -r scrum runtime', 'proot -b scrum runtime', 'proot -w scrum runtime',
      'bwrap --setenv K scrum runtime', 'bwrap --bind x scrum runtime', 'bwrap --ro-bind x scrum runtime', 'bwrap --symlink x scrum runtime', 'bwrap --tmpfs scrum runtime', 'runcon -u scrum runtime',
      'runcon scrum runtime', 'runcon -t scrum runtime',
    ])
      assert.equal(isRefused(command), false, command)
  })
})
