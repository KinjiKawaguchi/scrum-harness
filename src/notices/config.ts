/** The `mergeNotice` section of the configuration: who the merge train's comments come from, and the label that hands a pull request to the train. */
export type MergeNoticeConfig = { readonly logins: readonly string[]; readonly label: string }

/**
 * The section, or undefined when it is absent or cannot be read. Without it no notice is made: a section that is half there widens nothing. A login is kept as written, trimmed;
 * a blank one is left out, and the section needs at least one login and a label.
 */
export function parseMergeNotice(raw: unknown): MergeNoticeConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { logins, label } = raw as { readonly logins?: unknown; readonly label?: unknown }
  if (!Array.isArray(logins) || typeof label !== 'string' || label.trim() === '') return undefined
  const names = logins.flatMap((one): string[] => (typeof one === 'string' && one.trim() !== '' ? [one.trim()] : []))
  return names.length === 0 ? undefined : { logins: [...new Set(names)], label: label.trim() }
}
