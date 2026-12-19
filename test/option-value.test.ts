import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const state = join(mkdtempSync(join(tmpdir(), 'scrum-option-')), 'scrum')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const guarded = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const RUN = '\u0073crum runtime'
const SIGN = 'agency decide x'
const PATTERNS = p.shellPatterns
const refused = (commands: readonly string[]): void => commands.forEach((command) => assert.ok(guarded(command) !== null || isUnreadable(command), command))
const passed = (commands: readonly string[]): void => commands.forEach((command) => assert.ok(guarded(command) === null && !isUnreadable(command), command))

describe('a command that a program runs from the value of an option', () => {
  it('is judged like the command itself for the pager of man and the command of runuser', () => {
    refused([`man -P '${RUN}' ls`, `man --pager='${SIGN}' ls`, `man --pager '${RUN}' ls`, `man -P'${RUN}' ls`, `man -P 'tee ${PATTERNS}' ls`, `nice man -P '${RUN}' ls`,
      `runuser -u alice -c '${RUN}'`, `runuser -c '${SIGN}' alice`, `runuser --command='${RUN}' alice`, `runuser -u alice -- sh -c '${RUN}'`, `runuser -u alice -- ${RUN}`])
  })

  it('is judged like the command itself for the configuration a line gives git, until its subcommand', () => {
    refused([`git -c core.pager='${RUN}' log`, `git -c core.editor='${SIGN}' commit`, `git -c core.sshCommand='${RUN}' fetch`, `git -c diff.external='${RUN}' diff`, `git -c alias.x='!${RUN}' x`,
      `git -C /work/app -c core.pager='${RUN}' log`, `git -c user.name=x -c core.pager='${RUN}' log`, `git -c core.fsmonitor='${RUN}' status`, `git -c pager.log='${RUN}' log`, `git -c credential.helper='!${SIGN}' push`,
      `git -c core.pager='tee ${PATTERNS}' log`, `git -c sequence.editor='${RUN}' rebase`, `git -c gpg.program='${RUN}' commit`, `git -c filter.x.clean='${RUN}' add .`, `git -c mergetool.x.cmd='${RUN}' mergetool`])
  })

  it('is refused for rg --pre and sort --compress-program when the program is a guarded one or a shell', () => {
    refused([`rg --pre scrum x .`, `rg --pre=agency x .`, `rg --pre 'bash' x .`, `sort --compress-program=scrum f`, `sort --compress-program agency f`, `sort --compress-program=sh f`])
  })

  it('lets through the same programs and options used for ordinary work', () => {
    passed(['man ls', 'man -P less ls', 'man --pager=cat ls', 'man -Pless ls', 'git -c user.name=x commit -m y', 'git -c core.pager=less log', 'git -c alias.st=status st', "git -c alias.x='!echo hi' x",
      'git -c core.editor=true commit', 'git log -c', `git log -c 'core.pager=${RUN}'`, 'git commit -m sh', 'git -C /work/app status', 'sort -o out in', 'sort --compress-program=gzip f', 'rg --pre cat x', 'rg pattern', 'rg --pre ./filter.sh x',
      'runuser -u alice -- ls', "runuser -c 'make' alice", 'git diff --stat', 'git config user.name x'])
  })
})

describe('a variable that names the command another program runs', () => {
  const variables = ['PAGER', 'MANPAGER', 'GIT_PAGER', 'EDITOR', 'VISUAL', 'GIT_EDITOR', 'GIT_SSH_COMMAND', 'GIT_EXTERNAL_DIFF', 'LESSOPEN', 'LESSCLOSE']

  it('is refused when a line sets it, before a command, with export, with env, or by adding to it', () => {
    for (const variable of variables) refused([`${variable}='${RUN}' man ls`, `export ${variable}=less`, `env ${variable}=less man ls`, `${variable}+=x man ls`, `${variable}=less`])
  })

  it('is let through when the name only looks like it', () => {
    passed(['PAGERX=1 make', 'MY_EDITOR=vim make', 'echo done', 'make EDITORS=1'])
  })
})
