import { optionOf } from './compose-words.ts'
import { toolOf } from './tool-names.ts'

/** The letters of the options that take a value, in front of the subcommand of a container program, and the one among those of `bake` that names a file. */
export const GLOBAL_LETTERS = 'Hcl'
const BAKE_LETTER = 'f'

/** The commands of a container program that read files of their own, other than `compose`: a pod that `podman` plays, and the targets that `buildx` bakes. */

/** The container programs that have the subcommands that read files, and the program of the plugin that bakes. */
export const CONTAINER_PROGRAMS: readonly string[] = ['docker', 'podman', 'podman-remote', 'nerdctl', 'finch']
export const BUILDX_PROGRAMS: readonly string[] = ['docker-buildx']

/** The programs whose `kube play` plays a pod (`docker` may stand in for `podman`). */
const KUBE_PROGRAMS = ['podman', 'podman-remote', 'docker']

export type Kind = 'compose' | 'kube' | 'bake'

export type Given = {
  readonly kind: Kind
  /** The files that the options name (`-` for the input), and the text that options give in place of a file. */
  readonly files: readonly string[]
  readonly texts: readonly string[]
  /** The folders that the options hand over to a build. */
  readonly contexts: readonly string[]
  /** Whether the program builds the images of the pod from the folder of its file. */
  readonly isBuild: boolean
}

/** The options of `podman` that take the next word as their value. */
const PODMAN_VALUED = ['--connection', '--url', '--root', '--runroot', '--runtime', '--storage-driver', '--storage-opt', '--cgroup-manager', '--identity', '--module', '--tmpdir', '--volumepath', '--events-backend', '--hooks-dir', '--conmon', '--network-cmd-path', '--imagestore', '--log-level', '--remote-host', '--remote-uds', '--ssh', '--tls-cert', '--tls-key', '--tls-ca', '--tls-details', '--out', '--cpu-profile', '--memory-profile', '--default-mounts-file', '--network-config-dir', '--cdi-spec-dir', '--max-workers', '--namespace', '--network-backend', '--registries-conf', '--pull-option', '--runtime-flag']

/** The options in front of the subcommand of `docker` that take the next word as their value. */
const GLOBAL_VALUED = new Set(['--config', '-H', '--host', '-c', '--context', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey', '--builder', ...PODMAN_VALUED])
const KUBE_VALUED = new Set(['--annotation', '--authfile', '--cert-dir', '--configmap', '--context-dir', '--creds', '--ip', '--log-driver', '--log-opt', '--mac-address', '--network', '--publish', '--seccomp-profile-root', '--signature-policy', '--userns', '--replace-with'])
/** The attributes of a target that name a path of this machine. */
const PATH_ATTRIBUTES = /(^|\.)(context|dockerfile|output|cache-from|cache-to|secret|ssh|contexts\.[^.]*)$/

/** The kind of command that the words are, and where its options start: after the words that name `kube play`; for `bake`, after the program, as its options stand anywhere after it. Null for another command. */
export function kindOf(rest: readonly string[]): { readonly kind: 'kube' | 'bake'; readonly at: number } | null {
  const name = toolOf(rest[0] ?? '')
  const isPlugin = BUILDX_PROGRAMS.includes(name)
  if (!isPlugin && !CONTAINER_PROGRAMS.includes(name)) return null
  const places: number[] = []
  for (let at = 1; at < rest.length && places.length < 2; at += 1) {
    const word = rest[at] as string
    const { name: option, value } = optionOf(word, GLOBAL_LETTERS)
    if (GLOBAL_VALUED.has(option) && value === null) at += 1
    else if (!word.startsWith('-')) places.push(at)
  }
  const [first, second] = places.map((place) => rest[place] as string)
  if (isPlugin ? first === 'bake' || first === 'f' : first === 'bake' || (first === 'buildx' && (second === 'bake' || second === 'f'))) return { kind: 'bake', at: 1 }
  if (KUBE_PROGRAMS.includes(name) && ((first === 'kube' && second === 'play') || (first === 'play' && second === 'kube'))) return { kind: 'kube', at: (places[1] as number) + 1 }
  return null
}

export const isRemote = (file: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(file)
/** A file, or a list of files, that `bake` is given with the scheme that says a file is in the folder it runs in (`cwd://`), as the paths without it. */
export const withoutCwdScheme = (files: string): string => files.replace(/cwd:\/\//gi, '')

/** What the options of `podman kube play` name: its files, the files of its configmaps, and the folder of its build. */
function kubeGiven(words: readonly string[], from: number): Given {
  const files: string[] = []
  const contexts: string[] = []
  let isBuild = false
  for (let at = from; at < words.length; at += 1) {
    const word = words[at] as string
    const joined = /^(--[\w-]+)=(.*)$/s.exec(word)
    const name = joined?.[1] ?? word
    const value = joined === null ? words[at + 1] ?? '' : joined[2] as string
    if (!word.startsWith('-') || word === '-') {
      if (!isRemote(word)) files.push(word)
      continue
    }
    if (name === '--configmap') files.push(...value.split(',').filter((file) => file !== ''))
    else if (name === '--context-dir') contexts.push(value)
    else if (name === '--build') isBuild = joined === null || joined[2] !== 'false'
    if (KUBE_VALUED.has(name) && joined === null) at += 1
  }
  return { kind: 'kube', files, texts: [], contexts, isBuild }
}

/** What the options of `buildx bake` name: its files, and the attributes of its targets that are set on the line, as text of the file of a target. */
function bakeGiven(words: readonly string[], from: number): Given {
  const files: string[] = []
  const texts: string[] = []
  for (let at = from; at < words.length; at += 1) {
    const word = words[at] as string
    const { name, value: joined } = optionOf(word, BAKE_LETTER)
    const value = joined ?? words[at + 1] ?? ''
    if (name === '-f' || name === '--file') files.push(withoutCwdScheme(value))
    else if (name === '--set') texts.push(...setText(value))
  }
  return { kind: 'bake', files, texts, contexts: [], isBuild: false }
}

/** The text of a file of a target that stands for `target.attribute=value` on the line. */
function setText(setting: string): readonly string[] {
  const at = setting.indexOf('=')
  if (at === -1) return []
  const key = PATH_ATTRIBUTES.test(setting.slice(0, at).replace(/\+$/, '')) ? 'context' : 'args'
  return [`${key} = ${JSON.stringify(setting.slice(at + 1))}`]
}

/** What the options of a `kube play` or `bake` command give, or null where the words are neither. */
export function givenOf(words: readonly string[]): Given | null {
  const found = kindOf(words)
  if (found === null) return null
  return found.kind === 'kube' ? kubeGiven(words, found.at) : bakeGiven(words, found.at)
}
