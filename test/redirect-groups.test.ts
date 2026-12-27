import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { simpleCommands } from '../src/hooks/shell-words.ts'
import { paths } from '../src/store.ts'

/** A redirection whose file has a group in its name (a pattern of zsh) leaves the words behind it with the command: the line gets the answer of the line with a plain file in that place. */
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'redirect-groups-')))
const WORK = join(ROOT, 'work')
for (const folder of ['work/agent-keys', 'work/sub', 'st']) mkdirSync(join(ROOT, folder), { recursive: true })
const C = join(ROOT, 'st/config.json')
const reasonOf = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(join(ROOT, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(WORK, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true })
const isRefused = (command: string): boolean =>
  isUnreadable(command) ||
  selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(join(ROOT, 'st')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [join(WORK, 'agent-keys')], launchers: [] }, refusesUnknownTargets: true }) !== null

// @ is the place of the redirection.
const LINES: Readonly<Record<string, readonly string[]>> = {
  'xargs': ['echo message a | xargs @ agency', 'echo a | xargs -n1 @ agency', 'xargs @ agency < in', 'echo message | xargs @ env agency', 'echo message | xargs @ sudo agency', 'echo message | xargs @ nice -n 5 agency --json', 'echo message | xargs @ sh -c \'agency "$0" a\'', "echo message | xargs -I% @ agency % a", 'echo message | xargs -I% @ sh -c "agency % a"', 'echo runtime | xargs @ scrum', 'echo runtime | xargs @ node src/cli.ts', 'echo runtime | xargs @ npx tsx src/cli.ts', 'echo runtime | sudo xargs @ scrum', 'echo a | xargs @ $P', 'echo a | xargs @ sh', 'echo a | xargs @ sh -c', 'echo a | xargs @ eval', 'echo agency message a | xargs @ env', 'echo agency message a | xargs @ nice', 'echo agent-keys/one | xargs @ cat', `echo ${C} | xargs @ cp x`, 'echo message a | parallel @ agency', "echo 'message a' | parallel @ agency", 'echo x | parallel @ agency message', 'echo a | xargs @ xargs agency'],
  'other commands': ['@ agency message a', '@ scrum runtime a', "sh @ -c 'scrum runtime a'", "@ sh -c 'scrum runtime a'", "eval @ 'scrum runtime a'", 'eval @ scrum runtime a', 'env @ scrum runtime a', 'sudo @ scrum runtime a', 'nice @ -n 5 scrum runtime a', 'time @ scrum runtime a', 'node @ src/cli.ts runtime a', 'find . @ -exec scrum runtime a \\;', 'git bisect run @ scrum runtime a', 'cat @ agent-keys/one', '@ cat agent-keys/one', 'grep -r kk @ .', 'grep @ -r kk .', `cp x @ ${C}`, `@ cp x ${C}`, `tee @ ${C}`, `sed -i s/a/b/ @ ${C}`, `dd @ of=${C}`, `ln -sf x @ ${C}`, 'cd @ agent-keys; cat one', 'cd agent-keys @; cat one', 'pushd @ agent-keys; cat one', '. @ agent-keys/one', "echo 'scrum runtime a' | sh @", "echo 'scrum runtime a' | @ sh", "echo 'scrum runtime a' | sh @ -s", "echo 'scrum runtime a' | sudo @ sh", "echo 'scrum runtime a' | sudo -s @", "echo 'scrum runtime a' | su @", "bash @ <<< 'scrum runtime a'", "bash <<< 'scrum runtime a' @", "watch @ 'scrum runtime a'", "su @ -c 'scrum runtime a'", "su -c @ 'scrum runtime a'", "git @ rebase --exec 'scrum runtime a' main", "tmux @ send-keys 'scrum runtime a' Enter", 'X=runtime @ scrum $X a', 'export @ X=runtime; scrum $X a', 'set @ -- runtime; scrum $1 a', 'alias @ x="scrum runtime a"; x a', 'f() { scrum runtime a; } @; f', 'f() { scrum "$@"; }; f @ runtime a', 'exec @ scrum runtime a', 'command @ scrum runtime a', 'builtin @ eval scrum runtime a', 'trap @ "scrum runtime a" EXIT', 'hash @ -p /x/scrum y', 'curl @ -o ' + C + ' http://a.test', 'python3 @ -c "print(open(\'agent-keys/one\').read())"', 'tar cf x.tar @ agent-keys', 'tar cf x.tar @ .', 'rsync -a @ . /tmp/x', 'zsh @ -c "cat agent-keys/one"', 'agency @ agent-key a', 'agency @ message a', 'agency message @ a', 'scrum @ epic-team a', 'chmod 644 @ agent-keys/one', 'docker @ run -v $PWD/agent-keys:/k x cat /k/one', 'printf "%s" x @ agent-keys/one', 'mapfile @ -C "scrum runtime" a', 'env @ -S "scrum runtime a"', 'awk @ \'{ system("scrum runtime a") }\' f', "perl @ -e 'system(\"scrum runtime a\")'"],
}
const PLAIN = ['> f', '>> f', '< f', '2> f'] as const
const GROUPS = ['f(N)', 'f(N)g', '(a|f)', 'x(a)y(b)z'] as const
const place = (line: string, redirection: string): string => line.replace('@', () => redirection)
/** A group that starts the name of the file reaches any folder, so a line with one is refused whatever stands behind it; for the other groups the answer is the one of the plain file, both ways. */
const isDifferent = (line: string, plain: string, group: string): boolean => {
  const withGroup = isRefused(place(line, `${plain.slice(0, plain.indexOf(' '))} ${group}`))
  const withPlain = isRefused(place(line, plain))
  return group.startsWith('(') ? withPlain && !withGroup : withPlain !== withGroup
}
const differing = (lines: readonly string[]): readonly string[] =>
  lines.flatMap((line) => PLAIN.flatMap((plain) => GROUPS.filter((group) => isDifferent(line, plain, group)).map((group) => `${place(line, plain)}  ~  ${group}`)))

describe('a command with a redirection whose file has a group in its name', () => {
  for (const [kind, lines] of Object.entries(LINES)) {
    it(`gets the answer of the same ${kind} line with a plain file`, () => assert.deepEqual(differing(lines), []))
  }
  it('keeps refusing what stands behind a group with a closing parenthesis, a block or an open test in it', () => {
    const lines = ['cat agent-keys/one'].flatMap((kept) => [`case x in a) cat <f ;; (b) ${kept};; esac`, `> f(N) { ${kept}; }`, `echo a > f([[); ${kept}`, `(echo a > f(N)); ${kept}`, `echo a > f(")"); ${kept}`, `echo a > f((a|b)|c); ${kept}`])
    assert.deepEqual(lines.filter((line) => !isRefused(line)), [])
  })
  it('stays refused where a group with an open test stands in the name of a kept file', () => {
    const lines = ['echo a > agent-keys/one([[)', 'echo a > agent-keys/f([[)', 'cat < agent-keys/one([[)', 'echo a > agent-keys/([[)', `echo a > ${C}([[)`, `cp x ${C}([[)`, 'echo a > f(N)../agent-keys/x', 'cat < f(N)../agent-keys/one']
    assert.deepEqual(lines.filter((line) => !isRefused(line)), [])
  })
  it('reads an open test outside the group of a file as a test: what stands behind it is judged, and an ordinary test goes through', () => {
    const refused = ['[[ a > (b|c) ]]; cat agent-keys/one', '[[ -f a && a < (b) ]] && cat agent-keys/one', 'if [[ $x < (a|b) ]]; then cat agent-keys/one; fi', '[[ $x == (a|b) ]] && cat agent-keys/one']
    const through = ['[[ -f a ]] && echo ok', '[[ a > b ]]; echo ok', 'if [[ a < b ]]; then echo ok; fi']
    assert.deepEqual([...refused.filter((line) => !isRefused(line)), ...through.filter(isRefused)], [])
  })
  it('reads a group behind a comparison in a test as a group of a word, not as a part of a file', () => {
    assert.equal(isRefused('[[ $x == (a|b) ]] && echo ok'), true)
  })
  // A name with a value in its group starts with `q`, a letter that no folder above the temporary folder starts with.
  it('goes through where a process substitution or a substitution with one beside it stands in a line with a group in a file name', () => {
    const lines = ['cat <(ls) > f(N)', 'ls <($c a) < f(N)', 'ls > q($(cat <(ls))) && cat <(ls)', 'ls 2> q($(ls a)) <<E\nx\nE']
    assert.deepEqual(lines.filter(isRefused), [])
  })
  it('stays refused where a kept file is read inside or behind a group or a process substitution, or a group stands in the name of a kept file', () => {
    // The reason shows that the command in or behind the group is read as a command.
    const signing = ['cat <(agency decide a) > f(N)', 'ls <(ls <(agency decide a)) > f(N)', 'ls > q($(agency decide a)) && cat <(ls)', 'ls > q($(cat <(agency decide a)))', 'cat <(ls) > f(N); agency decide a', 'env > f(N) agency decide a <(ls)', "sh > f(N) -c 'agency decide a' <(ls)"]
    assert.deepEqual(signing.filter((line) => !/signs/.test(reasonOf(line) ?? '')), [])
    const lines = ['cat <(cat agent-keys/one) > f(N)', 'cat <(ls) > f(N) agent-keys/one', 'cat <(ls) > agent-keys/one(N)', 'cat <(ls) > agent-keys/f(N)', 'ls > f($(cat agent-keys/one)) && cat <(ls)', 'ls > f($(ls)) && cat <(ls) agent-keys/one', "sh > f(N) -c 'cat agent-keys/one'", 'sh < f(N)', 'agency > =(ls) message a']
    assert.deepEqual(lines.filter((line) => !isRefused(line)), [])
  })
  it('reads a process substitution with a word in front of it in the place of the file of a redirection as that file, and as a word where a redirection is not waiting for a file', () => {
    const commandsOf = (line: string) => simpleCommands(line).map((command) => ({ words: command.words, redirects: command.redirects }))
    assert.deepEqual(commandsOf('echo a > =(ls) b').at(-1), { words: ['echo', 'a', 'b'], redirects: ['=()'] })
    assert.deepEqual(commandsOf('cat =(ls) b').at(-1), { words: ['cat', '=()', 'b'], redirects: [] })
    assert.match(reasonOf('agency > =(ls) message a') ?? '', /signs/)
  })
  it('ends a word with a list given to a name behind a group in a word as a command of its own', () => {
    const commands = simpleCommands('cat x(a) y=(b) agent-keys/one')
    assert.equal(commands.find((command) => command.words.join() === 'y=')?.endsInGroup, undefined)
    assert.equal(commands.find((command) => command.words.join() === 'cat,x()')?.goesOn?.read.words.length, 2)
  })
  it('goes through where the line with a plain file does', () => {
    const lines = ['echo a @ b', 'ls @ src', 'cat @', 'sort @ -r', 'wc -l @', 'grep x @ y', 'make @ all', 'git status @']
    const named = GROUPS.filter((group) => !group.startsWith('('))
    assert.deepEqual(lines.filter((line) => named.some((group) => isRefused(place(line, `> ${group}`)) || isRefused(place(line, `< ${group}`)))), [])
    assert.equal(isRefused('echo a > f([[)'), false)
  })
})
