import { readJson, writeJson } from '../store.ts'

/**
 * The members that the harness started as the team's operating-system user, and as which user: the harness's own record, made when it starts the member, in a folder only
 * its user writes. What a session of that user says about itself (`drop/sessions`) is taken for a member only when this record names the member, since the folder is the
 * session's to write and the name of a file there is whatever the session chose.
 */
export type MemberUser = { readonly name: string; readonly user: string; readonly at: string }

export const readMemberUsers = (path: string): readonly MemberUser[] => {
  const raw = readJson<unknown>(path, [])
  return Array.isArray(raw) ? raw.filter((one): one is MemberUser => typeof one === 'object' && one !== null && typeof one.name === 'string' && typeof one.user === 'string' && typeof one.at === 'string') : []
}

export const isMemberUser = (path: string, name: string): boolean => readMemberUsers(path).some((one) => one.name === name)

export function recordMemberUser(path: string, entry: MemberUser): void {
  writeJson(path, [...readMemberUsers(path).filter((one) => one.name !== entry.name), entry])
}

export function forgetMemberUser(path: string, name: string): void {
  const rest = readMemberUsers(path).filter((one) => one.name !== name)
  if (rest.length !== readMemberUsers(path).length) writeJson(path, rest)
}
