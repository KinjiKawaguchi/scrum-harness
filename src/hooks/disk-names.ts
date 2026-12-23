/**
 * How the disk compares names. The disks of macOS and Windows tell names apart without regard to case, and those of macOS also take a letter with its accent written in one
 * piece for the same letter written in two, so two spellings of a name can be one file. A comparison of a name that the guard keeps is made on the text this returns.
 */
export function onDisk(name: string): string {
  return process.platform === 'darwin' || process.platform === 'win32' ? name.normalize('NFD').toLowerCase() : name
}

/** Whether two names are the same name on the disk of this machine. */
export const isSameOnDisk = (left: string, right: string): boolean => onDisk(left) === onDisk(right)

/** Whether a text holds a name, as the disk of this machine compares names. */
export const includesOnDisk = (text: string, name: string): boolean => onDisk(text).includes(onDisk(name))
