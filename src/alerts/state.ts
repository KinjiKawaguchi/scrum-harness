import { readJson, writeJson, type Paths } from '../store.ts'
import { emptyChoices, advanceEmpty } from './empty.ts'
import { advanceEpics, epicViews } from './epic.ts'
import type { AlertInput } from './rules.ts'
import { advanceOtherHooks } from '../members/guard-hooks.ts'
import { EMPTY_ALERT_STATE, type AlertState, type SilentEntry } from './types.ts'

const isRecordOfText = (value: unknown): value is Readonly<Record<string, string>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((one) => typeof one === 'string')
const isTextList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')

const isSilentEntry = (value: unknown): value is SilentEntry => typeof value === 'object' && value !== null && typeof (value as SilentEntry).since === 'string' && typeof (value as SilentEntry).label === 'string'

/** The record of findings the lead has not acted on, or null when the state has none (written before it was kept) or it is not of the form. */
function silentOf(value: unknown): Readonly<Record<string, SilentEntry>> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const entries = Object.entries(value).filter((entry): entry is [string, SilentEntry] => isSilentEntry(entry[1]))
  return entries.length === 0 ? null : Object.fromEntries(entries)
}

/** The other hooks seen in each settings file. A file whose record is not of the form is left out, so that it is looked at as for the first time. */
function otherHooksOf(value: unknown): AlertState['otherHooks'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Readonly<Record<string, string>>] => isRecordOfText(entry[1])))
}

/** Reads the state. If it is absent or broken, starts from a state in which nothing has been seen. */
export function readAlertState(p: Paths): AlertState {
  const raw = readJson<Partial<Record<keyof AlertState, unknown>>>(p.alertsState, {})
  const silent = silentOf(raw.silent)
  const otherHooks = otherHooksOf(raw.otherHooks)
  return {
    epics: isRecordOfText(raw.epics) ? raw.epics : EMPTY_ALERT_STATE.epics,
    empty: isRecordOfText(raw.empty) ? raw.empty : EMPTY_ALERT_STATE.empty,
    desktopSent: isTextList(raw.desktopSent) ? raw.desktopSent : EMPTY_ALERT_STATE.desktopSent,
    liaisonSent: isTextList(raw.liaisonSent) ? raw.liaisonSent : EMPTY_ALERT_STATE.liaisonSent,
    ownerPushedAt: isRecordOfText(raw.ownerPushedAt) ? raw.ownerPushedAt : EMPTY_ALERT_STATE.ownerPushedAt,
    ...(silent === null ? {} : { silent }),
    ...(otherHooks === undefined ? {} : { otherHooks }),
  }
}

export function writeAlertState(p: Paths, state: AlertState): void {
  writeJson(p.alertsState, state)
}

/**
 * From the current picture, advances the time first seen for "an Epic with nobody working on it" and "a member with no issue to hand over".
 * Those that were fixed (work started, something became handable) are dropped. The fingerprints of notifications already shown are carried over as they are.
 */
export function advanceAlertState(input: AlertInput): AlertState {
  const { snapshot, members, acks, dispatches, alerts, config, now } = input
  const otherHooks = advanceOtherHooks(alerts.otherHooks, input)
  const hooksSeen = otherHooks === undefined || otherHooks === alerts.otherHooks ? alerts : { ...alerts, otherHooks }
  if (snapshot === null) return hooksSeen
  return {
    ...hooksSeen,
    epics: advanceEpics(alerts.epics, epicViews(snapshot, members, config), now),
    empty: advanceEmpty(alerts.empty, emptyChoices(snapshot, members, acks, dispatches, config, now), now),
  }
}
