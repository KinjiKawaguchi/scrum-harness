/**
 * The `mergeNotice` section of the configuration: who the merge train's comments come from (logins, and optionally the numeric ids of those accounts: with ids, the ids alone decide),
 * the label that hands a pull request to the train, and optionally the folders that hold the key the train comments with (`keyDirs`, absolute or under `~/`), which a member's
 * session is kept from. A login or an id says whose account wrote a comment; it does not say that the merge train wrote it.
 */
export type MergeNoticeConfig = { readonly logins: readonly string[]; readonly ids: readonly number[]; readonly label: string; readonly keyDirs?: readonly string[] }

/**
 * The section, or undefined when it is absent or cannot be read. Without it no notice is made: a section that is half there widens nothing. A login is kept as written, trimmed;
 * a blank one is left out, and the section needs at least one login and a label. A `keyDirs` that is not a list of absolute paths (or `~/` paths) makes the section unreadable, so that a
 * folder that was meant to be guarded is never dropped without a word.
 */
export function parseMergeNotice(raw: unknown): MergeNoticeConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { logins, ids, label, keyDirs } = raw as { readonly logins?: unknown; readonly ids?: unknown; readonly label?: unknown; readonly keyDirs?: unknown }
  if (!Array.isArray(logins) || typeof label !== 'string' || label.trim() === '') return undefined
  const names = logins.flatMap((one): string[] => (typeof one === 'string' && one.trim() !== '' ? [one.trim()] : []))
  const numbers = Array.isArray(ids) ? ids.filter((one): one is number => Number.isSafeInteger(one) && one > 0) : []
  const dirs = keyDirs === undefined ? [] : parseKeyDirs(keyDirs)
  return names.length === 0 || dirs === null ? undefined : { logins: [...new Set(names)], ids: [...new Set(numbers)], label: label.trim(), ...(dirs.length === 0 ? {} : { keyDirs: dirs }) }
}

const isAbsolute = (path: string): boolean => path.startsWith('/') || path.startsWith('~/')

/** A list of absolute paths, without the root itself and without `..`, or null when it is anything else. */
function parseKeyDirs(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw)) return null
  const dirs = raw.map((one) => (typeof one === 'string' ? one.trim().replace(/\/+$/, '') : ''))
  const isValid = dirs.every((dir) => isAbsolute(dir) && dir !== '' && dir !== '~' && !dir.split('/').includes('..') && !dir.includes('\0'))
  return isValid ? [...new Set(dirs)] : null
}
