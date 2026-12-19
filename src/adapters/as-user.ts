import type { Run } from './run.ts'

/** Where the start scripts of a user's windows are kept: a folder the harness's user and that user (and no one else) can open and change, made by the setup script. */
export const startFolderOf = (user: string): string => `/var/lib/scrum-start/${user}`

/**
 * A command line run as another operating-system user: through `sudo` without a password prompt (`-n`, so it fails rather than asks), in that user's home (`-H`),
 * with none of the harness's own environment (sudo resets it), which is what keeps a session of one team from the credentials of the user that started it.
 */
export const asUserArgv = (user: string, argv: readonly string[]): readonly string[] => ['sudo', '-n', '-H', '-u', user, '--', ...argv]

/**
 * What a window of a user's runs: the folder is entered by the user (the harness's own user may not be able to), files the session makes are closed to every
 * account but the user and the team's group (`umask 007`), and the program is given the environment as `env` does.
 */
export const asUserWindow = (user: string, dir: string, env: readonly string[], argv: readonly string[]): readonly string[] =>
  asUserArgv(user, ['sh', '-c', 'umask 007; cd "$0" && exec "$@"', dir, 'env', ...env, ...argv])

/**
 * A `Run` whose programs run as the user, with files the user makes closed to every account but the user and the team's group (`umask 027`: the group reads, so
 * the harness's own user, a member of it, can see the worktrees; no one else can). The folder a call runs in is the user's own, so it need not be one the
 * harness's user can enter.
 */
export const runAsUser = (user: string, run: Run): Run => (command, args, timeoutMs, input, env) => {
  const [program = 'sudo', ...rest] = asUserArgv(user, ['sh', '-c', 'umask 027; exec "$@"', 'sh', ...(env === undefined ? [] : ['env', ...Object.entries(env).map(([key, value]) => `${key}=${value}`)]), command, ...args])
  return run(program, rest, timeoutMs, input)
}
