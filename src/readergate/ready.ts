import type { Config } from '../config.ts'
import type { Ports } from '../ports/index.ts'
import type { OpenPull } from '../ports/reader-gate.ts'
import { carries, checkPass, DEFAULT_HANDOFF_LABEL, FIX_MAIN_LABEL, type GoOrder } from './check.ts'

/** A pull request that carries the handoff label and passes the check for a lead train: the head, since when it has carried the label, and what to name it by. */
export type ReadyPull = { readonly head: string; readonly since: string; readonly title: string; readonly url: string; /** Who opened it, when the code host said */ readonly author?: string }

/** An open pull request that carries the fix-main label: what to name it by. */
export type FixPull = { readonly title: string; readonly url: string }

/** The open pull requests of a repository that carry the fix-main label, by number. */
export const fixMainPulls = (pulls: readonly OpenPull[]): Readonly<Record<string, FixPull>> =>
  Object.fromEntries(pulls.filter((one) => one.labels.includes(FIX_MAIN_LABEL)).map((one) => [String(one.number), { title: one.title, url: one.url }]))

/** A pull request that carries the handoff label, whose go does not stand because of the order of the go, the label and the head: what the order is, and what to name it by. */
export type MisorderedPull = GoOrder & { readonly head: string; readonly title: string; readonly url: string }

/** What one read of a repository's pull requests with the handoff label found, each by number. */
export type HandoffRead = { readonly ready: Readonly<Record<string, ReadyPull>>; readonly misordered: Readonly<Record<string, MisorderedPull>> }

/**
 * The open pull requests of a repository that are not drafts and carry the handoff label, sorted by what `scrum pass check` says: those that pass (`ready`, each with the time the
 * label was put on) and those whose go does not stand for the order of the go, the label and the head (`misordered`). Any other that does not pass is left out: what stops it is
 * said by its own rule. Null when a read could not be answered, so that nothing is said of a pull request whose state is not known.
 */
export function readHandoff(pulls: readonly OpenPull[], repo: string, config: Config, ports: Ports, label: string = DEFAULT_HANDOFF_LABEL): HandoffRead | null {
  const ready: Record<string, ReadyPull> = {}
  const misordered: Record<string, MisorderedPull> = {}
  for (const pull of pulls.filter((one) => !one.isDraft && carries(one.labels, label))) {
    const check = checkPass(config, ports.passCheck, { repo, number: pull.number }, label)
    if (check.code === 2) return null
    if (check.goOrder !== undefined) misordered[String(pull.number)] = { ...check.goOrder, head: pull.headSha, title: pull.title, url: pull.url }
    if (check.code === 1) continue
    const events = ports.passCheck.events(repo, pull.number, label)
    const since = events?.filter((event) => event.kind === 'label').map((event) => event.at).toSorted().at(-1)
    if (since === undefined) return null
    ready[String(pull.number)] = { head: check.head ?? pull.headSha, since, title: pull.title, url: pull.url, ...(pull.author === undefined ? {} : { author: pull.author }) }
  }
  return { ready, misordered }
}
