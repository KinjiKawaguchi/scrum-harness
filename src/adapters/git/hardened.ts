import type { Run } from '../run.ts'
import { realObjectsRun } from './real-objects.ts'

/**
 * The harness runs git in the clones of the ticket sessions, and a session writes in the `.git` it shares with the clone: its configuration, its hooks, its
 * attributes. What git runs from there as the harness's own user (a hook, a file-system monitor, a filter, a credential helper) would run outside every limit
 * the session was given. So the harness's own calls take these settings on the command line, which beat the repository's, and refuse a clone whose
 * configuration holds an entry that runs a program and that a command line cannot set aside.
 */
const SET_ASIDE: readonly string[] = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.sshCommand=false',
  'core.gitProxy=false',
  'core.pager=cat',
  'core.editor=false',
  'core.alternateRefsCommand=',
  'diff.external=',
  'protocol.ext.allow=never',
  'protocol.allow=user',
  'transfer.credentialsInUrl=die',
]

/** The entries of a repository's configuration that run a program or retarget a remote and that cannot be set aside by name: a name belongs to a driver, a section or a file the entry makes up. */
const RUNS_A_PROGRAM: readonly RegExp[] = [
  /^include(if)?\./,
  /^filter\..+\.(clean|smudge|process)$/,
  /^diff\..+\.(command|textconv)$/,
  /^merge\..+\.(driver|recursivedriver)$/,
  /^(difftool|mergetool)\..+\.(cmd|path)$/,
  /^remote\..+\.(uploadpack|receivepack|vcs|proxy)$/,
  /^url\..+\.(insteadof|pushinsteadof)$/,
  /^credential\..*helper$/,
  /^gpg\..*program$/,
  /^gpg\.ssh\.defaultkeycommand$/,
  /^submodule\..+\.update$/,
  /^trailer\..+\.command$/,
  /^(alias|pager)\./,
  /^protocol\./,
  /^core\.(worktree|askpass)$/,
  /^extensions\.worktreeconfig$/,
]

/** The git calls of `run` with the settings that set aside what a session planted, and with the objects read as they are (real-objects.ts). Other programs go through as they are. */
export function hardenedRun(run: Run): Run {
  const objects = realObjectsRun(run)
  return (command, args, timeoutMs, input, env) => objects(command, command === 'git' ? [...SET_ASIDE.flatMap((setting) => ['-c', setting]), ...args] : args, timeoutMs, input, env)
}

/**
 * The entries of the configuration of the repository at `dir` that run a program (`RUNS_A_PROGRAM`), or null when it holds none. The configuration is read, not
 * run: `git config --list` executes nothing. When it cannot be read the answer is that it cannot be trusted, which is the same refusal.
 */
export function programsInConfig(run: Run, dir: string): readonly string[] | null {
  const listed = run('git', ['-C', dir, 'config', '--local', '--no-includes', '--list', '-z'])
  if (listed.status !== 0) return ['(the configuration could not be read)']
  const keys = listed.stdout.split('\0').filter((entry) => entry !== '').map((entry) => entry.split('\n')[0] ?? '')
  const found = keys.filter((key) => RUNS_A_PROGRAM.some((pattern) => pattern.test(key.toLowerCase())))
  return found.length === 0 ? null : [...new Set(found)].toSorted()
}
