import { toolOf } from './tool-names.ts'

/**
 * The paths of this machine that a program hands to another environment: a folder that a container program mounts, the context that it builds from, the folders that a storage or a cluster
 * program uploads, the files that a transfer program is told to send or fetch. What the program then does there is out of the guard's sight, so each such path is read as a folder that
 * is copied whole to itself: the reasons that stop a copy of a folder that holds a key, or of one that writes a file of the guard, stop the line.
 */

const CONTAINER_PROGRAMS = new Set(['docker', 'docker-compose', 'podman', 'nerdctl', 'buildah', 'finch', 'lima', 'nerdctl.lima'])
const TRANSFER_PROGRAMS = new Set(['sftp', 'ftp', 'lftp', 'tnftp'])

/** The values of an option: in the next word, or stuck to the name (`-v/path`, `--volume=/path`, `-v=/path`). A short one may stand behind letters that take no value (`-itv /path`). */
function valuesOf(words: readonly string[], names: readonly string[]): readonly string[] {
  return words.map((word) => word.replace(/^-[ditPq]+(?=v)/, '-')).flatMap((word, at) => {
    if (names.includes(word)) return words[at + 1] === undefined ? [] : [words[at + 1] as string]
    const long = names.find((name) => name.startsWith('--') && word.startsWith(`${name}=`))
    if (long !== undefined) return [word.slice(long.length + 1)]
    const short = names.find((name) => /^-[A-Za-z]$/.test(name) && word.startsWith(name) && word.length > name.length)
    return short === undefined ? [] : [word.slice(short.length).replace(/^=/, '')]
  })
}

/** The path of the machine in the value of a volume (`/path:/in/container[:options]`), which is what stands in front of the first colon. */
const volumeSource = (value: string): string => value.split(':')[0] as string

/** The path of the machine in the value of a mount or a secret (`type=bind,source=/path,target=/in/container`, `id=name,src=/path`), or an empty text where it names none. */
function mountSource(value: string): string {
  const found = value.split(',').map((part) => /^(?:source|src)=(.*)$/s.exec(part)).find((match) => match !== null)
  return found?.[1] ?? ''
}

/** The words of a command behind one of its words that are not options. */
const operandsAfter = (words: readonly string[], word: string): readonly string[] => words.slice(words.indexOf(word) + 1).filter((one) => !one.startsWith('-'))

/** The options of a build whose value is a name or a setting and no path. */
const NAMES_NO_PATH = new Set(['-t', '--tag', '--build-arg', '--label', '--target', '--platform', '--progress', '--network', '--add-host', '--cache-from', '--cache-to'])
/** The options of the container program itself that take the next word. */
const OF_THE_PROGRAM = new Set(['-H', '--host', '-c', '--context', '--config', '-l', '--log-level'])
/** Whether `build` is the command of the container program itself, and not one that runs in a container or the name of a service. */
const isBuild = (words: readonly string[]): boolean => words.slice(0, words.indexOf('build')).every((word, at) => word.startsWith('-') || OF_THE_PROGRAM.has(words[at - 1] ?? '') || ['buildx', 'builder', 'image'].includes(word))
/** The words of a build that are not options, nor the value of one that is no path: its context and its files. */
function buildOperands(words: readonly string[]): readonly string[] {
  const behind = words.slice(words.indexOf('build') + 1)
  return behind.filter((word, at) => !word.startsWith('-') && !NAMES_NO_PATH.has(behind[at - 1] ?? ''))
}

function ofContainer(words: readonly string[]): readonly string[] {
  const mounted = [...valuesOf(words, ['-v', '--volume']).map(volumeSource), ...valuesOf(words, ['--mount', '--secret']).map(mountSource)]
  return words.includes('build') && isBuild(words) ? [...mounted, ...buildOperands(words)] : mounted
}

/** The command of a cloud program that copies a folder without being told to (`sync`): its operands are paths of this machine, or addresses of the other side, which no path is. */
function ofStorage(words: readonly string[]): readonly string[] {
  return words.some((word, index) => word === 's3' && words[index + 1] === 'sync') ? operandsAfter(words, 'sync') : []
}

/** The files and folders that a cluster program is told to read and send (`--from-file=name=path`, `--filename path`). */
function ofCluster(words: readonly string[]): readonly string[] {
  const fromFile = valuesOf(words, ['--from-file', '--from-env-file'])
  return [...fromFile, ...valuesOf(words, ['-f', '--filename'])]
}

type PathsOf = (words: readonly string[]) => readonly string[]
const PATH_OF: ReadonlyMap<string, PathsOf> = new Map<string, PathsOf>([...[...CONTAINER_PROGRAMS].map((name): [string, PathsOf] => [name, ofContainer]), ['aws', ofStorage], ['kubectl', ofCluster]])

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`
/** Whether a variable or a substitution decides the path, other than the two folders that the guard knows. */
const isDecidedLater = (path: string): boolean => /[$`]/.test(path.replace(/^\$(?:(?:HOME|PWD)(?!\w)|\{(?:HOME|PWD)\})/, ''))
/** The line of shell that stands for a path being handed over: a copy of the folder to itself, or to another machine where the line does not show the path (`$(pwd)`), which is then only read. */
export const asCopy = (path: string): string => `rsync -a ${quoted(path)} ${isDecidedLater(path) ? 'handed:over' : quoted(path)}`

/** The lines of shell that stand for what a program hands over. */
export function handedPathLines(name: string, words: readonly string[]): readonly string[] {
  const paths = PATH_OF.get(toolOf(name))?.(words) ?? []
  return paths.filter((path) => path !== '').map(asCopy)
}

/** The line of shell that stands for a file that is fetched: its place is written, and not read. A place that the line does not show gives none. */
const asFetched = (path: string): string => `rsync -a handed:over ${quoted(path)}`

/** What a transfer program is told in its input: `put local [remote]` sends a path of this machine, `get remote [local]` writes one, and `!line` runs a line of shell here. */
export function transferLines(name: string, texts: readonly string[]): readonly string[] {
  if (!TRANSFER_PROGRAMS.has(toolOf(name))) return []
  return texts.flatMap((text) => text.split(/\r?\n|;/)).flatMap((line) => {
    // In a batch a `-` or a `@` may stand in front, and the names are read in any case.
    const told = line.trim().replace(/^[-@]+/, '')
    if (told.startsWith('!')) return [told.slice(1)]
    const [verb = '', ...operands] = told.split(/\s+/)
    const command = verb.toLowerCase()
    const plain = operands.filter((operand) => !operand.startsWith('-'))
    if (['put', 'mput', 'reput'].includes(command)) return plain.slice(0, 1).map(asCopy)
    return ['get', 'mget', 'reget'].includes(command) ? plain.slice(1, 2).filter((path) => !isDecidedLater(path)).map(asFetched) : []
  })
}

/** The list behind `commands=` where other parameters stand beside it (`commands=["a","b"],workingDirectory=["/srv"]`). */
const LIST_OF_COMMANDS = /(?:^|,)commands=(\[(?:[^\]"]|"(?:[^"\\]|\\.)*")*\])/s

/** The command lines in the parameters of a command that a cloud program runs on a machine (`commands=line`, `{"commands":["line"]}`, `commands=["line"]`). */
export function parameterLines(name: string, words: readonly string[]): readonly string[] {
  if (toolOf(name) !== 'aws' || !words.includes('ssm')) return []
  return valuesOf(words, ['--parameters']).flatMap((value) => {
    const text = LIST_OF_COMMANDS.exec(value)?.[1] ?? value.replace(/^commands=/, '')
    try {
      const parsed: unknown = JSON.parse(text)
      const lines = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { commands?: unknown }).commands : parsed
      return Array.isArray(lines) ? lines.filter((line): line is string => typeof line === 'string') : []
    } catch {
      return [text]
    }
  })
}
