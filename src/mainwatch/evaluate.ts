import { alertsOf } from '../alerts/config.ts'
import { minutesSince, ownerNotice, spanText } from '../alerts/text.ts'
import type { AlertEvaluation } from '../alerts/types.ts'
import type { Config } from '../config.ts'
import { makeFinding } from '../findings/types.ts'
import type { ReaderRecord } from '../readergate/record.ts'
import type { Failing, MainRecord, MainState } from './record.ts'

const NOTHING: AlertEvaluation = { findings: [], owner: [] }

/** The failing jobs on one line: each by name, and the step it failed at when that is known. */
export function failingText(failing: readonly Failing[]): string {
  const shown = failing.slice(0, 3).map((one) => (one.failedStep === null ? one.name : `${one.name} (step "${one.failedStep}")`))
  return `${shown.join(', ')}${failing.length > 3 ? ` and ${failing.length - 3} more` : ''}`
}

/** A sentence for a red main whose failed jobs the harness has already run again, so the reader does not start by doing the same. */
const rerunText = (state: MainState): string => (state.failing.some((one) => one.runId !== null && (state.rerun ?? []).includes(one.runId)) ? 'The harness already ran the failed jobs again once, and they failed again. ' : '')

/** What waits behind a red main, as the finding says it: the fix on its way (a pull request with the fix-main label), and the merge-ready pull requests that wait with who opened each. */
export function waitingText(repo: string, reader: ReaderRecord | null | undefined): string {
  const fixMain = reader?.fixMain?.[repo]
  if (fixMain === undefined) return ''
  const fixes = Object.keys(fixMain).map((number) => `${repo}#${number}`)
  const waiting = Object.entries(reader?.ready?.[repo] ?? {}).filter(([number]) => !(number in fixMain)).map(([number, pull]) => `${repo}#${number}${pull.author === undefined ? '' : ` (${pull.author})`}`)
  const fix = fixes.length === 0 ? 'No pull request with the fix-main label is open.' : `The fix on its way: ${fixes.join(', ')}.`
  const held = waiting.length === 0 ? '' : ` Merge-ready and waiting behind it: ${waiting.join(', ')}; tell their authors.`
  return ` ${fix}${held}`
}

/**
 * M-MAIN-RED: a repository's main has had a failing check that counts for `leadMinutes` minutes. High: every pull request merges on top of a main that is red, and
 * nobody sees it unless a person looks. After `ownerMinutes` the owner is told too, in one line with the failing job. The finding and the notice end when main is green.
 */
export function evaluateMainRed(record: MainRecord | null, config: Config, now: Date, reader?: ReaderRecord | null): AlertEvaluation {
  const watch = alertsOf(config).mainWatch
  if (record === null || watch === undefined) return NOTHING
  const red = Object.entries(record.repos).flatMap(([repo, state]) => {
    if (state.redSince === null || !watch.repos.includes(repo)) return []
    const minutes = minutesSince(state.redSince, now)
    return minutes < watch.leadMinutes ? [] : [{ repo, state, since: state.redSince, minutes }]
  })
  return {
    findings: red.map(({ repo, state, since, minutes }) =>
      makeFinding({
        rule: 'M-MAIN-RED',
        subject: repo,
        keySuffix: since,
        severity: 'high',
        minutes,
        message: `The main branch of ${repo} has had a failing check for ${spanText(minutes)}: ${failingText(state.failing)}.${waitingText(repo, reader)}`,
        fix: `Read the failing job${state.failing[0]?.url == null ? '' : ` (${state.failing[0].url})`}. ${rerunText(state)}If it failed on something outside the code (a download, a runner), run it again; otherwise fix or revert the commit that broke it`,
      }),
    ),
    owner: red
      .filter(({ minutes }) => minutes >= watch.ownerMinutes)
      .map(({ repo, state, since, minutes }) =>
        ownerNotice({
          key: `M-MAIN-RED:${repo}:${since}`,
          head: `M-MAIN-RED ${repo}`,
          push: `The main branch of ${repo} has been red for ${spanText(minutes)}: ${failingText(state.failing)}.`,
          waitingLabels: [],
          line: `main of ${repo} is red for ${spanText(minutes)} (${failingText(state.failing)})`,
          throttle: { key: `main:${repo}`, minutes: 24 * 60 },
          config,
        }),
      ),
  }
}
