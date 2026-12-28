import type { LaunchPlan, MemberHost } from '../../ports/members.ts'
import { asUserWindow } from '../as-user.ts'
import { realRun, type Run } from '../run.ts'

/** The program of a Codex session. */
export const CODEX = 'codex'

/** The switch that turns the hooks of Codex on for one session, whatever a settings file says of it. */
export const HOOKS_ON = ['--enable', 'hooks'] as const

/** How long Codex has to say which features are on, in milliseconds. */
const ANSWER_MS = 20_000

/** What `codex features list` prints for the feature when it is on: its name, its stage, and `true`. */
const SAYS_ON = /^hooks[ \t].*[ \t]true[ \t\r]*$/m

/** The feature switches of a command line, each with its feature. */
const switchesOf = (argv: readonly string[]): readonly string[] =>
  argv.flatMap((word, index) => {
    const feature = argv[index + 1]
    return (word === '--enable' || word === '--disable') && feature !== undefined ? [word, feature] : []
  })

const turnsHooksOn = (argv: readonly string[]): boolean => argv.some((word, index) => word === HOOKS_ON[0] && argv[index + 1] === HOOKS_ON[1])

/** The command that asks Codex for its features the way the session is started: the same switches, folder, environment and user. */
function questionOf(plan: LaunchPlan): readonly string[] {
  const env = Object.entries(plan.env).map(([key, value]) => `${key}=${value}`)
  const argv = [CODEX, ...switchesOf(plan.argv), 'features', 'list']
  return plan.asUser === undefined ? ['sh', '-c', 'cd "$0" && exec "$@"', plan.dir, 'env', ...env, ...argv] : asUserWindow(plan.asUser, plan.dir, env, argv)
}

/** Why a Codex session must not be started from this plan, or null: its command line does not turn the hooks on, or Codex itself does not say that they are. */
export function hooksProblem(plan: LaunchPlan, run: Run): string | null {
  if (!turnsHooksOn(plan.argv)) return `its command line has no ${HOOKS_ON.join(' ')}`
  const [program = 'sh', ...args] = questionOf(plan)
  const answer = run(program, args, ANSWER_MS)
  const said = (answer.stderr.trim() || answer.stdout.trim()).replace(/\s+/g, ' ').slice(0, 160)
  if (answer.status !== 0) return `Codex did not say which features are on${said === '' ? '' : `: ${said}`}`
  return SAYS_ON.test(answer.stdout) ? null : 'Codex does not say that its hooks are on'
}

/**
 * The host, with every start of a Codex session held to one condition: Codex says that its hooks are on. Without them the guard judges nothing, so the
 * start fails with the reason instead. Each way to start a session ends in the host's `start`, so none can leave the condition out.
 */
export const withCodexHooks = (host: MemberHost, run: Run = realRun): MemberHost => ({
  ...host,
  start: (session, plan) => {
    const problem = plan.argv[0] === CODEX ? hooksProblem(plan, run) : null
    if (problem !== null) throw new Error(`a Codex session starts only with the hooks of the harness on, and ${problem}. Update Codex, then start it again`)
    host.start(session, plan)
  },
})
