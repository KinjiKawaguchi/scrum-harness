/**
 * The `mergeNotice` section of the configuration: who the merge train's comments come from (logins, and optionally the numeric ids of those accounts: with ids, the ids alone decide),
 * and the label that hands a pull request to the train. A login or an id says whose account wrote a comment; it does not say that the merge train wrote it.
 */
export type MergeNoticeConfig = { readonly logins: readonly string[]; readonly ids: readonly number[]; readonly label: string }

/**
 * The section, or undefined when it is absent or cannot be read. Without it no notice is made: a section that is half there widens nothing. A login is kept as written, trimmed;
 * a blank one is left out, and the section needs at least one login and a label.
 */
export function parseMergeNotice(raw: unknown): MergeNoticeConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { logins, ids, label } = raw as { readonly logins?: unknown; readonly ids?: unknown; readonly label?: unknown }
  if (!Array.isArray(logins) || typeof label !== 'string' || label.trim() === '') return undefined
  const names = logins.flatMap((one): string[] => (typeof one === 'string' && one.trim() !== '' ? [one.trim()] : []))
  const numbers = Array.isArray(ids) ? ids.filter((one): one is number => Number.isSafeInteger(one) && one > 0) : []
  return names.length === 0 ? undefined : { logins: [...new Set(names)], ids: [...new Set(numbers)], label: label.trim() }
}
