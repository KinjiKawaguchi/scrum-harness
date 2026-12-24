import { basename } from 'node:path'

/**
 * How the disk compares names. The disks of macOS and Windows tell names apart without regard to case, and those of macOS also take a letter with its accent written in one
 * piece for the same letter written in two, so two spellings of a name can be one file. A comparison of a name that the guard keeps is made on the text this returns.
 */
export function onDisk(name: string): string {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return name
  // Letters without accents have one small form each, and a line is made of little else.
  if (/^[\0-\x7f]*$/.test(name)) return name.toLowerCase()
  // The disk folds by the folding of the standard, which takes some signs for letters (the long s, the sharp s, the ligatures): small letters first (the capital sharp s has no capital of its own), then capitals and small letters again, and the accents once more since a letter may turn into one that has them.
  return name.normalize('NFD').toLowerCase().toUpperCase().toLowerCase().normalize('NFD').replaceAll('\u03c2', '\u03c3')
}

/** Whether two names are the same name on the disk of this machine. */
export const isSameOnDisk = (left: string, right: string): boolean => onDisk(left) === onDisk(right)

/** Whether a path is a folder or inside it, as the disk compares names. */
export const isInsideOnDisk = (path: string, folder: string): boolean => `${onDisk(path)}/`.startsWith(`${onDisk(folder)}/`)

/** Whether a text holds a name, as the disk of this machine compares names. */
export const includesOnDisk = (text: string, name: string): boolean => onDisk(text).includes(onDisk(name))

/** The name of the file a path ends in, as the disk compares names: the name of a program as the system looks it up. */
export const nameOf = (path: string): string => onDisk(basename(path))
