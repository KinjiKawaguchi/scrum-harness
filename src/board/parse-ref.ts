import { shortRepo, type Config } from '../config.ts'

export type Ref = { readonly repo: string; readonly number: number }

/** `N` is an issue of the default repository; `name#N` names one of the configured repositories by its short name. */
export function parseRef(text: string, config: Config): Ref | null {
  const [name, digits] = text.includes('#') ? text.split('#') : [undefined, text]
  if (digits === undefined || !/^\d+$/.test(digits)) return null
  const repo = name === undefined ? config.defaultRepo : config.repos.find((one) => shortRepo(one) === name)
  return repo === undefined ? null : { repo, number: Number(digits) }
}
