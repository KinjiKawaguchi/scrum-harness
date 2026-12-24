import { existsSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { readingsOf, resolved } from './folder-paths.ts'

/** What each path was found to be, for the judgement that is running. */
const known = new Map<string, string>()

/** Forgets what the files were found to be: a judgement starts from the disk as it is. */
export const forgetRealPaths = (): void => known.clear()

/** The path with every symlink of the parts that exist resolved, so a link into the store or over the configuration is the file it points at. */
export function canonical(path: string): string {
  const seen = known.get(path)
  if (seen !== undefined) return seen
  const real = canonicalNow(path)
  known.set(path, real)
  return real
}
/** Where a link leads when what it leads to is not there yet: a write to it makes that file. The path itself where it is not a link, or where its target is there (a real path is found from that). */
function followedWhereDangling(path: string): string {
  let at = path
  for (let hops = 0; hops < 40; hops += 1) {
    let target: string
    try {
      target = readlinkSync(at)
    } catch {
      return at
    }
    if (existsSync(at)) return at
    const folder = dirname(at)
    let real = folder
    try {
      real = realpathSync(folder)
    } catch {
      // A folder that is not there is read as text.
    }
    at = resolved(real, target)
  }
  return at
}

function canonicalNow(path: string): string {
  let existing = followedWhereDangling(resolved(process.cwd(), path))
  const rest: string[] = []
  while (!existsSync(existing) && dirname(existing) !== existing) {
    rest.unshift(basename(existing))
    existing = dirname(existing)
  }
  try {
    return join(realpathSync(existing), ...rest)
  } catch {
    return resolved(process.cwd(), path)
  }
}

/** Every file a path may be: each reading of it, as it is and with its links followed. */
export const targetsOf = (path: string): readonly string[] => readingsOf(process.cwd(), path).flatMap((reading) => [reading, canonical(reading)])
