import { readOwnJson, writeJson, readOwnRecords } from '../store.ts'

/**
 * The members that the harness started as the team's operating-system user, and as which user: the harness's own record, made when it starts the member, in a folder only
 * its user writes. What a session of that user says about itself (`drop/sessions`) is taken for a member only when this record names the member, since the folder is the
 * session's to write. The names and users in it are the ones the harness started a member with (its own configuration), never what a session or a file name says.
 */
export type MemberUser = { readonly name: string; readonly user: string; readonly at: string }

/** The harness's user, taken when the process starts: it is who the record's file must belong to, and a process does not change user. */
const HARNESS_UID = process.getuid?.()

/** The longest the record is read: a team has a few dozen members. */
const MAX_RECORD_BYTES = 64 * 1024

/** The record, read as a file of the harness's user that decides who is given messages: a link, a file of another owner, one with a second name and a long one are none. `owner` is the harness's user (a test gives another). */
export const readMemberUsers = (path: string, owner?: number): readonly MemberUser[] => {
  const raw = readOwnJson<unknown>(path, [], MAX_RECORD_BYTES, owner ?? HARNESS_UID)
  return Array.isArray(raw) ? raw.filter((one): one is MemberUser => typeof one === 'object' && one !== null && typeof one.name === 'string' && typeof one.user === 'string' && typeof one.at === 'string') : []
}

export const isMemberUser = (path: string, name: string): boolean => readMemberUsers(path).some((one) => one.name === name)

export function recordMemberUser(path: string, entry: MemberUser, owner?: number): void {
  const held = readOwnRecords<MemberUser>(path, MAX_RECORD_BYTES, owner ?? HARNESS_UID)
  writeJson(path, [...held.filter((one) => one.name !== entry.name), entry])
}

export function forgetMemberUser(path: string, name: string): void {
  const held = readMemberUsers(path)
  const rest = held.filter((one) => one.name !== name)
  if (rest.length !== held.length) writeJson(path, rest)
}
