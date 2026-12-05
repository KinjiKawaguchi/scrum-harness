import { loadSnapshot } from '../board/snapshot.ts'
import { readMemberSources } from '../members/funding.ts'
import { memberEntries } from '../members/list-json.ts'
import { reportOf } from '../members/command.ts'
import { readStandby, viewStandby } from '../members/standby.ts'
import type { RuntimeDeps } from './handle.ts'
import type { MemberFact, RuntimeError } from './types.ts'

/**
 * The `members` op (agency#2173): for each member the harness has configured, whether it runs, the funding source of the node it runs on, and whether the lead put it on
 * standby. These four facts and nothing else (the node reads nothing more, and a session's content is never in them); they are the ones of `scrum member list --json`.
 * `source` has a value only while the member runs, and standby is the harness's own, an expired one left out.
 */
export function members(deps: RuntimeDeps): { readonly result: { readonly members: readonly MemberFact[] } } | { readonly error: RuntimeError } {
  const { p, config, now, ports } = deps
  const sources = readMemberSources(p.memberSources)
  const standby = viewStandby(readStandby(p.memberStandby), loadSnapshot(p), config, now).active
  const entries = memberEntries(config, reportOf(config, ports), sources, standby, new Map())
  return { result: { members: entries.map(({ name, running, source, standby: mark }): MemberFact => ({ name, running, source, standby: mark })) } }
}
