import { posix } from 'node:path'
import { isWrittenOut } from './gh-downloads.ts'
import { checkTime } from './judging-time.ts'
import { OUTPUT_NAMED, readWords, type Given } from './wget-settings.ts'

/*
 * The files that `wget` names itself (`url_file_name` in `url.c`): the last part of the path of an address, in the folder of `--directory-prefix` or in the one the line is in, with the host and the
 * folders of the address in front where it is told so. A name that the line does not show may be the one of any file in the folder, and with many pages, of any file below it.
 */

/** A folder that `wget` writes in under names that the line does not show, and whether it makes folders below it. */
type Folder = { readonly place: string; readonly isBelowToo: boolean }
type Outputs = { readonly files: readonly string[]; readonly folders: readonly Folder[] }
const NONE: Outputs = { files: [], folders: [] }

/** What stands for a value that the line does not show. */
const UNSHOWN = '$'

/** The parts of an address: the kind, the host with a port, the path, and whether a query follows, which stays in the name. */
function partsOf(address: string): { readonly kind: string; readonly host: string; readonly path: string; readonly hasQuery: boolean } {
  const plain = address.replace(/\$\{[^{}]*\}/g, UNSHOWN)
  const [, kind = 'http', host = '', path = '', query] = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(?:[^/?#]*@)?([^/?#]*)([^?#]*)(\?)?/is.exec(plain) ?? []
  // A value in the place of the host may hold a path as well.
  return { kind: kind.toLowerCase(), host, path: path === '' && host.includes(UNSHOWN) ? `/${UNSHOWN}` : posix.normalize(`/${path}`), hasQuery: query !== undefined }
}

/** A part of a path as `wget` writes it into a name: `%HH` as the sign it stands for, other than a slash. */
const decoded = (part: string): string => part.replace(/%([0-9a-f]{2})/gi, (written, code: string) => (code.toLowerCase() === '2f' ? written : String.fromCharCode(Number.parseInt(code, 16))))

/** The switches that decide it, by what they set. The order in which the options and the settings are read is not known here, so one that is given both ways, or by a value that the line does not show, leaves the name open. */
const SWITCHES = [['recursive', 'mirror'], ['page-requisites'], ['directories', 'force-directories'], ['host-directories'], ['protocol-directories'], ['spider']]
const isUnsettled = (given: readonly Given[]): boolean => SWITCHES.some((names) => {
  const ofThem = given.filter(({ name }) => names.includes(name))
  return new Set(ofThem.map(({ isOff }) => isOff)).size > 1 || ofThem.some(({ value }) => value.includes(UNSHOWN))
})

/** How the options say that the outputs are named. */
type Naming = { readonly isMany: boolean; readonly isFlat: boolean; readonly hasFolders: boolean; readonly isHostLeftOut: boolean; readonly isHostAlone: boolean; readonly hasKind: boolean; readonly isAnyName: boolean; readonly cut: number | null; readonly page: string }

function namingOf(given: readonly Given[]): Naming {
  const isOpen = isUnsettled(given)
  const isOn = (...names: readonly string[]): boolean => given.some(({ name, isOff }) => names.includes(name) && !isOff)
  const isOff = (one: string): boolean => given.some(({ name, isOff: isLeftOut }) => name === one && isLeftOut)
  // Of two values the last one counts, but the order of the options and the settings is not known here.
  const valueOf = (one: string, otherwise: string): string => {
    const values = new Set(given.flatMap(({ name, value }) => (name === one ? [value] : [])))
    return values.size > 1 ? UNSHOWN : [...values][0] ?? otherwise
  }
  const cut = valueOf('cut-dirs', '0')
  const isMany = isOn('recursive', 'mirror', 'page-requisites')
  const isFlat = isOff('directories') && !isOpen
  return {
    isMany, isFlat, hasFolders: isOpen || (!isFlat && (isMany || isOn('force-directories', 'directories'))), isHostLeftOut: isOff('host-directories'),
    isHostAlone: !isOff('host-directories') && !isOn('protocol-directories', 'span-hosts'), hasKind: isOn('protocol-directories'),
    isAnyName: isOpen || isOn('content-disposition', 'trust-server-names', 'metalink-over-http', 'input-file', 'input-metalink'), cut: /^\d+$/.test(cut) ? Number(cut) : null, page: valueOf('default-page', 'index.html'),
  }
}

/** What an address is saved as below the folder, or where in it, if the line does not show the name. */
function savedAs(address: string, naming: Naming): { readonly name: string } | Folder {
  const { kind, host, path, hasQuery } = partsOf(address)
  const isBelowHost = naming.isHostAlone && !naming.isFlat && !naming.isAnyName && host !== '' && !host.includes(UNSHOWN)
  if (naming.isMany) return { place: isBelowHost ? host : '.', isBelowToo: !naming.isFlat }
  const whole = path.split('/').slice(1)
  const page = whole.at(-1) || naming.page
  const isPattern = kind === 'ftp' && /[*?[]/.test(page)
  const front = !naming.hasFolders ? [] : [...(naming.hasKind ? [kind] : []), ...(naming.isHostLeftOut ? [] : [host]), ...whole.slice(0, -1).slice(naming.cut ?? 0)]
  if (naming.isAnyName || naming.cut === null || isPattern || [...front, page].some((part) => part.includes(UNSHOWN))) return { place: '.', isBelowToo: naming.hasFolders }
  return { name: [...front, page].map(decoded).join('/') + (hasQuery ? '?' : '') }
}

/** The files that the words behind the program name by their addresses, and the folders where a name is not shown: with `isMoreGiven`, `xargs` gives more addresses than the words have. */
function outputsOf(words: readonly string[], isMoreGiven = false): Outputs {
  const { given, addresses: written } = readWords(words)
  // A word without a host is no address: `wget` stops at it. With `--base`, `wget2` joins a word without a kind to that address, and the line does not show what comes of it.
  const isJoined = given.some(({ name }) => name === 'base') && written.some((one) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(one))
  const addresses = [...written.filter((one) => partsOf(one).host !== ''), ...(isJoined ? [UNSHOWN] : [])]
  const read = namingOf(given)
  const naming = { ...read, isAnyName: read.isAnyName || isMoreGiven }
  // With an output of its own everything goes there, and `--spider` keeps nothing.
  if (given.some(({ name, isOff }) => name === 'output-document' || (name === 'spider' && !isOff && !isUnsettled(given)))) return NONE
  const saved = [...new Set(addresses)].map((address) => {
    checkTime()
    return savedAs(address, naming)
  })
  const folders = [...saved.filter((one) => 'place' in one), ...(naming.isAnyName ? [{ place: '.', isBelowToo: naming.hasFolders }] : [])]
  const named = given.flatMap(({ name, value }) => (name === 'directory-prefix' ? [value === '' ? '.' : value] : []))
  // A folder that only a variable names may be the one the line is in.
  const prefixes = named.length === 0 ? ['.'] : [...named, ...(named.every(isWrittenOut) ? [] : ['.'])]
  const below = (place: string): readonly string[] => prefixes.map((prefix) => (place === '.' ? prefix : `${prefix}/${place}`))
  return {
    files: [...new Set(saved.flatMap((one) => ('name' in one ? below(one.name) : [])))],
    folders: [...new Map(folders.flatMap(({ place, isBelowToo }) => below(place).map((path) => [`${path}\0${isBelowToo}`, { place: path, isBelowToo }] as const))).values()],
  }
}

/** The files that `wget` names by an address, as options of the command that name an output. */
export const namedByAddress = (words: readonly string[]): readonly string[] => outputsOf(words).files.flatMap((file) => [`--${OUTPUT_NAMED}`, file])

/** The folders where `wget` writes under names that the line does not show. */
export const foldersOfWget = (words: readonly string[], isMoreGiven: boolean): readonly Folder[] => outputsOf(words, isMoreGiven).folders
