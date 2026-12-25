import { effective } from './command-reach.ts'
import { nameOf } from './disk-names.ts'

/** How a program that runs the words behind it is written: the options that take the next word, how many words of its own stand in front of the command, and the word that the command stands behind. */
interface Front {
  readonly valued: ReadonlySet<string>
  readonly ownWords: number
  readonly behind: ReadonlySet<string> | null
}

const front = (valued: string, ownWords = 0, behind = ''): Front => ({ valued: new Set(valued.split(' ')), ownWords, behind: behind === '' ? null : new Set(behind.split(' ')) })
const IN_CONTAINER = front('-e --env --env-file -u --user -w --workdir -v --volume --mount -p --publish --name --network --entrypoint -l --label -h --hostname --platform --pull --gpus -m --memory --cpus', 1, 'exec run')
const OF_PACKAGES = front('-p --package -w --workspace -C --dir --filter --cwd', 0, 'exec x dlx run')
const OF_PYTHON = front('--with --python -p --project --directory --extra --group --package --env-file', 0, 'run')
const BEHIND_DASHES = front('', 0, '--')

/**
 * Programs that run the words behind them, beside the ones of `WRAPPERS`: a command behind one of these is read as one of its own only to tell whether it calls a program that is given by a pattern.
 * `noglob` is not here: the shell leaves the patterns behind it as they are.
 */
const FRONTS: ReadonlyMap<string, Front> = new Map([
  ['-', front('')],
  ['nocorrect', front('')],
  ['repeat', front('', 1)],
  ['caffeinate', front('-t -w')],
  ['arch', front('-arch -d -e')],
  ['screen', front('-S -c -e -h -p -s -t -T')],
  ['entr', front('')],
  ['chronic', front('')],
  ['firejail', front('')],
  ['torsocks', front('-a -P -p -u')],
  ['strace', front('-a -b -E -e -I -o -O -P -p -s -S -u -X')],
  ['ltrace', front('-a -A -D -e -F -l -n -o -p -s -u -w -x')],
  ['valgrind', front('')],
  ['numactl', front('-C -i -m -N -p')],
  ['runuser', front('-u -g -G -s -w')],
  ['ssh', front('-b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w', 1)],
  ['npx', front('-p --package -w --workspace')],
  ['bunx', front('-p --package')],
  ['uvx', front('--from --with -p --python')],
  ['fd', front('', 0, '-x -X --exec --exec-batch')],
  ['fdfind', front('', 0, '-x -X --exec --exec-batch')],
  ['docker', IN_CONTAINER],
  ['podman', IN_CONTAINER],
  ['npm', OF_PACKAGES],
  ['pnpm', OF_PACKAGES],
  ['yarn', OF_PACKAGES],
  ['bun', OF_PACKAGES],
  ['deno', front('-c --config --import-map --env-file', 0, 'run')],
  ['corepack', front('')],
  ['uv', OF_PYTHON],
  ['poetry', OF_PYTHON],
  ['pipenv', OF_PYTHON],
  ['bundle', front('', 0, 'exec')],
  ['asdf', front('', 0, 'exec')],
  ['direnv', front('', 1, 'exec')],
  ['launchctl', front('', 1, 'asuser')],
  ['adb', front('', 0, 'shell')],
  ['perf', front('-e -o -p -C -r -F', 0, 'stat record')],
  ['gdb', front('', 0, '--args')],
  ['nix', front('', 0, '-c --command --')],
  ['lldb', BEHIND_DASHES],
  ['kubectl', BEHIND_DASHES],
  ['dotenv', BEHIND_DASHES],
  ['dotenvx', BEHIND_DASHES],
  ['mise', BEHIND_DASHES],
  ['op', BEHIND_DASHES],
  ['aws-vault', BEHIND_DASHES],
])

/** Where the command stands that the program at the front of the words runs, or -1 where none is there. */
function commandAt(words: readonly string[], { valued, ownWords, behind }: Front): number {
  const start = behind === null ? 1 : words.findIndex((word) => behind.has(word)) + 1
  if (start === 0) return -1
  let own = ownWords
  for (let index = start; index < words.length; index += 1) {
    const word = words[index] as string
    if (valued.has(word)) index += 1
    else if (!word.startsWith('-') && own > 0) own -= 1
    else if (!word.startsWith('-')) return index
  }
  return -1
}

/** The command that the programs in front of the words run, one behind the other; null where no such program is in front. */
export function behindFronts(words: readonly string[]): readonly string[] | null {
  let rest = words
  while (rest.length > 0) {
    const found = FRONTS.get(nameOf(rest[0] as string))
    const at = found === undefined ? -1 : commandAt(rest, found)
    if (at === -1) break
    rest = effective(rest.slice(at))
  }
  return rest === words ? null : rest
}
