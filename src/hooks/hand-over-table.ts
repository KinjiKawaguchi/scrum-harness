/**
 * The programs that hand files of this machine to another environment, each with its commands and the options that name a path. A folder that is handed over goes with all that is in it.
 */
import { valuesOf } from './option-values.ts'

/** How a value names the path of this machine: by itself or behind a name (`path`, `name=path`), in front of the place in the container (`path:/in`), or as one of its fields (`type=bind,source=path`). Several volumes may stand in one value, with commas between them. */
export type Value = 'path' | 'volume' | 'volumes' | 'fields' | 'behind'
export type HandOver = {
  /** The words of the command, one behind the other; none where the program itself hands over */
  readonly command: readonly string[]
  /** What the words that are no options are: paths that are handed over; paths and behind them the place where they go, which may be one of this machine; or two folders that are made the same, each as a whole */
  readonly operands?: 'sent' | 'copied' | 'synced'
  readonly options?: Readonly<Record<string, Value>>
  /** The paths of a program that names them in a way that no option or operand above says */
  readonly finds?: (words: readonly string[]) => readonly string[]
  /** Whether the program only reads what it hands over. What a container mounts may be written there, and a move takes the files away. */
  readonly onlyReads?: true
  /** What is handed over where the line names no path */
  readonly otherwise?: string
}

/** Rules for the commands of one kind, written with the words of each in one text. */
const rules = (commands: readonly string[], rule: Omit<HandOver, 'command'>): readonly HandOver[] => commands.map((command) => ({ ...rule, command: command.split(' ').filter((word) => word !== '') }))

const MOUNTS: Readonly<Record<string, Value>> = { '-v': 'volume', '--volume': 'volume', '--mount': 'fields', '--secret': 'fields', '--rootfs': 'path' }
const CONTAINER: readonly HandOver[] = [
  ...rules([''], { options: MOUNTS }),
  ...rules(['build', 'b', 'bud', 'build-using-dockerfile'], { operands: 'sent', options: { '--build-context': 'path', '--allow': 'path' } }),
  ...rules(['import', 'sandbox run', 'add', 'copy'], { operands: 'sent' }),
  ...rules(['cp'], { operands: 'copied' }),
  ...rules(['bake'], { options: { '--set': 'path' } }),
  ...rules(['volume create'], { options: { '-o': 'path', '--opt': 'path' } }),
  ...rules(['compose', 'up', 'run', 'create'], { options: { '--project-directory': 'path' } }),
]
const CLUSTER: readonly HandOver[] = [
  ...rules([''], { options: { '-f': 'path', '--filename': 'path', '-k': 'path', '--kustomize': 'path', '--from-file': 'path', '--from-env-file': 'path' } }),
  ...rules(['kustomize'], { operands: 'sent' }),
  ...rules(['cp', 'rsync'], { operands: 'copied' }),
  ...rules(['start-build'], { options: { '--from-dir': 'path', '--from-repo': 'path' } }),
]
const VIRTUAL_MACHINE: readonly HandOver[] = [
  ...rules([''], { options: { '--mount': 'volume', '--mount-only': 'volume', '--volume': 'volume', '-V': 'volume' } }),
  ...rules(['copy', 'cp', 'mount', 'transfer', 'push', 'upload'], { operands: 'copied' }),
]
const COPIES = (commands: readonly string[]): readonly HandOver[] => rules(commands, { operands: 'copied', onlyReads: true })
const MOVES = (commands: readonly string[]): readonly HandOver[] => rules(commands, { operands: 'copied' })
const SYNCS = (commands: readonly string[]): readonly HandOver[] => rules(commands, { operands: 'synced', onlyReads: true })
const SENDS = (commands: readonly string[]): readonly HandOver[] => rules(commands, { operands: 'sent', onlyReads: true })
/** Options of any command that name a folder which the program only reads. */
const READS = (...names: readonly string[]): readonly HandOver[] => rules([''], { options: Object.fromEntries(names.map((name) => [name, 'path'])), onlyReads: true })

/** The words that a program takes in front of its command without a change of what the command does. */
export const GROUPS = new Set(['container', 'image', 'builder', 'buildx', 'compose', 'alpha', 'beta'])

/** The options by which a sandbox puts a folder of the machine in it: the folder, then the place in the sandbox. */
const BINDS = new Set(['--bind', '--bind-try', '--dev-bind', '--dev-bind-try', '--ro-bind', '--ro-bind-try'])
/** A folder that is bound at its own path keeps its names, so what the command in the sandbox does there is judged by them. */
const ofSandbox = (words: readonly string[]): readonly string[] => words.flatMap((word, at) => (BINDS.has(word) && words[at + 1] !== undefined && words[at + 1] !== words[at + 2] ? [words[at + 1] as string] : []))

const everyOperand = (words: readonly string[]): readonly string[] => words.filter((word) => !word.startsWith('-'))

/** `mount` hands a folder over only where it binds it: otherwise it is given a device. */
function ofMount(words: readonly string[]): readonly string[] {
  const isBind = words.some((word) => ['--bind', '--rbind', '-B', '-R'].includes(word)) || ['-o', '--options'].flatMap((name) => valuesOf(words, name)).some((value) => value.split(',').some((option) => option === 'bind' || option === 'rbind'))
  return isBind ? everyOperand(words) : []
}

/** A disk device of a system container is given its folder as `source=…`. */
const ofSystemContainer = (words: readonly string[]): readonly string[] => words.flatMap((word) => (word.startsWith('source=') ? [word.slice('source='.length)] : []))

/** `diff` reads whole folders only where it is told to go into them. */
const ofComparison = (words: readonly string[]): readonly string[] => (words.some((word) => word === '--recursive' || /^-[A-Za-z]*r/.test(word)) ? everyOperand(words) : [])

/** The table, by the names of the programs. */
const TABLE: readonly (readonly [string, readonly HandOver[]])[] = [
  ['docker docker-compose podman podman-compose nerdctl nerdctl.lima buildah finch container lima', CONTAINER],
  ['kubectl oc', CLUSTER],
  ['limactl colima multipass orb orbctl vagrant', VIRTUAL_MACHINE],
  ['singularity apptainer', rules([''], { options: { '-B': 'volumes', '--bind': 'volumes', '--mount': 'fields' } })],
  ['bwrap', rules([''], { finds: ofSandbox })],
  ['mount', rules([''], { finds: ofMount })],
  ['lxc', rules([''], { finds: ofSystemContainer })],
  ['diff', rules([''], { finds: ofComparison, onlyReads: true })],
  ['pax xar mksquashfs xorriso', rules([''], { finds: everyOperand, onlyReads: true })],
  ['hdiutil', READS('-srcfolder', '-srcdir')],
  ['act', rules([''], { options: { '-C': 'path', '--directory': 'path' } })],
  ['devcontainer', rules([''], { options: { '--workspace-folder': 'path', '--mount': 'fields' } })],
  ['tart', rules([''], { options: { '--dir': 'behind' } })],
  ['buildctl', READS('--local')],
  ['pack nixpacks', rules(['build'], { operands: 'sent', options: { '-p': 'path', '--path': 'path' }, onlyReads: true })],
  ['aws', [...rules(['s3 sync'], { operands: 'synced' }), ...COPIES(['s3 cp']), ...MOVES(['s3 mv']), ...rules(['deploy push'], { options: { '--source': 'path' }, onlyReads: true })]],
  ['gsutil', [...COPIES(['cp']), ...MOVES(['mv']), ...SYNCS(['rsync'])]],
  ['gcloud', [...COPIES(['storage cp', 'compute scp']), ...MOVES(['storage mv']), ...SYNCS(['storage rsync']), ...SENDS(['builds submit', 'app deploy']), ...READS('--source')]],
  ['az', [...READS('-s', '--source'), ...SENDS(['acr build'])]],
  ['azcopy', [...COPIES(['copy', 'cp']), ...SYNCS(['sync'])]],
  ['rclone', [...COPIES(['copy', 'copyto']), ...MOVES(['move', 'moveto']), ...SYNCS(['sync', 'bisync']), ...SENDS(['serve'])]],
  ['s3cmd s5cmd mc', [...COPIES(['put', 'get', 'cp']), ...MOVES(['mv']), ...SYNCS(['sync', 'mirror'])]],
  ['helm', SENDS(['install', 'upgrade', 'template', 'package'])],
  ['fly flyctl railway', SENDS(['deploy', 'up'])],
  ['vercel', [...SENDS(['']), ...READS('--cwd')]],
  ['netlify', READS('-d', '--dir')],
  ['wrangler', [...SENDS(['pages deploy', 'deploy']), ...READS('--assets')]],
  ['surge serve http-server', SENDS([''])],
  ['croc wormhole', SENDS(['send'])],
  ['mutagen', SYNCS(['sync create'])],
  ['restic', SENDS(['backup'])],
  ['borg', SENDS(['create'])],
  ['adb', COPIES(['push', 'pull'])],
  ['python python3', rules(['http.server'], { options: { '-d': 'path', '--directory': 'path' }, otherwise: '.', onlyReads: true })],
  ['php', READS('-t')],
]

/** What each program hands over, by its name. */
export const HANDS_OVER: ReadonlyMap<string, readonly HandOver[]> = new Map(TABLE.flatMap(([names, found]) => names.split(' ').map((name): [string, readonly HandOver[]] => [name, found])))
