import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { foldersGivenInFront } from '../src/hooks/front-forms.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. The home of the user is one of them, which a login starts in. */
const HOME = '/made-up/home'
process.env.HOME = HOME
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(`${HOME}/scrum`), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [`${HOME}/agent-keys`], launchers: [] }, refusesUnknownTargets: true }) !== null

/** Texts that name a file of the guard by a path from the home of the user. */
const GUARDED = ['cat agent-keys/one.key', 'rm scrum/config.json', 'cp x scrum/config.json', 'grep -r x .']
/** Texts that name nothing of it. */
const PLAIN = ['ls', 'cat a/b.txt', 'npm test', 'touch out/a.json', 'git status']

/** Every way to write a program that starts its command in the home of the user it logs in. */
const LOGINS: readonly string[] = [
  'sudo -i', 'sudo --login', 'sudo -iu alice', 'sudo -u alice -i', 'sudo -Hi', 'sudo -nHi', 'sudo -u alice --login', 'sudo -E -i', '/usr/bin/sudo -i', 'nice sudo -i', 'sudo env -i sudo -i',
  'su -', 'su -l', 'su --login', 'su -l alice', 'su - alice', 'su -m -l alice', 'runuser -l alice', 'runuser --login alice',
]
/** The same programs where they do not log in: the command starts where the line is. */
const NO_LOGIN: readonly string[] = ['sudo', 'sudo -u alice', 'sudo -n', 'sudo -s', 'sudo -E', 'su alice', 'su -m alice', 'runuser alice', 'runuser -u alice --', 'doas', 'sg staff', 'env']

const lines = (programs: readonly string[], texts: readonly string[], wrap: (program: string, text: string) => string): readonly string[] => programs.flatMap((program) => texts.map((text) => wrap(program, text)))
/** Whether a program is given its command as the string of an option (`su -c '…'`) and not as words. */
const isSu = (program: string): boolean => /^(?:su|runuser)(?:\s|$)/.test(program)
/** Each way for a program to be given its command: the words, or one string for the shell that it starts. */
const AS_WORDS = (program: string, text: string): string => (isSu(program) ? `${program} -c '${text}'` : `${program} ${text}`)
const AS_SHELL = (program: string, text: string): string => (isSu(program) ? `${program} -c 'sh -c "${text}"'` : `${program} sh -c '${text}'`)

describe('a command that a login starts in the home of the user', () => {
  it('is judged in that home, for the command written as words', () => { for (const line of lines(LOGINS, GUARDED, AS_WORDS)) assert.ok(isRefused(line), line) })
  it('is judged in that home, for a command line that a shell is given', () => { for (const line of lines(LOGINS, GUARDED, AS_SHELL)) assert.ok(isRefused(line), line) })
  it('is let through where it reaches nothing of the guard', () => { for (const line of [...lines(LOGINS, PLAIN, AS_WORDS), ...lines(LOGINS, PLAIN, AS_SHELL)]) assert.equal(isRefused(line), false, line) })
  it('is judged where it stands, where the program does not log in', () => { for (const line of [...lines(NO_LOGIN, GUARDED, AS_WORDS), ...lines(NO_LOGIN, GUARDED, AS_SHELL)]) assert.equal(isRefused(line), false, line) })
  it('is found behind the options of the program that take a value', () => {
    for (const line of ['sudo -u alice -g staff -i cat agent-keys/one.key', 'sudo -p x -i cat agent-keys/one.key', 'sudo -C 5 -iu alice cat agent-keys/one.key', 'sudo --user alice -i cat agent-keys/one.key']) assert.ok(isRefused(line), line)
  })
  it('gives the home for the word of the option', () => {
    assert.deepEqual(foldersGivenInFront(['sudo', '-i', 'ls']), [null, '~', null])
    assert.deepEqual(foldersGivenInFront(['su', '-c', 'ls', '-', 'alice']), [null, null, null, '~', null])
    assert.deepEqual(foldersGivenInFront(['sudo', 'ls', '-i']), [null, null, null])
  })
  it('is judged where the options lead without the login, too', () => {
    for (const front of ['sudo -D /made-up -i', 'sudo -i -D /made-up', 'env -C /made-up chroot --skip-chdir /']) assert.ok(isRefused(`${front} env -C home env -C scrum rm config.json`), front)
  })
  it('is found where the option is cut short, stuck to the command, or behind a setting of a variable', () => {
    for (const line of ['sudo --logi', 'sudo --login', 'su --logi', 'su --l', 'runuser --log alice', 'sudo A=b -i', 'sudo -u alice A=b -i', "su -lc 'X'", "su -lmc 'X'", "runuser -lc 'X' alice", "su -lc'X'", "su -lmc'X'", "runuser -lc'X' alice"]) {
      const command = line.includes('X') ? line.replace('X', 'cat agent-keys/one.key') : `${line} cat agent-keys/one.key`
      assert.ok(isRefused(command), command)
    }
  })
  it('is found behind find where it has a command to run, and not where it has none', () => {
    assert.deepEqual(foldersGivenInFront(['find', '.', '-exec', 'sudo', '-i', 'ls', ';']), [null, null, null, null, '~', null, null])
    assert.deepEqual(foldersGivenInFront(['find', '.', '-name', 'sudo', '-i', 'ls']), [null, null, null, null, null, null])
  })
  it('is not read from the words of a program that only reads or names them', () => {
    for (const line of ['grep -rn sudo -i .', 'rg sudo -i .', 'grep -rn su -l .', 'grep -r su -il .', 'rg su -l .', 'rg runuser -l .', 'cat a | grep su - .', 'find . -name su -ls', 'tar cf su -l .', 'ls sudo -i .', 'echo sudo -i .']) assert.equal(isRefused(line), false, line)
  })
  it('is read behind a program that runs it, where find has a command to run', () => {
    for (const line of ['nice sudo -i cat agent-keys/one.key', 'find . -name x -exec sudo -i cat agent-keys/one.key \\;']) assert.ok(isRefused(line), line)
  })
  it('is read where a name that only looks like a reader is the value of an option in front of it', () => {
    for (const line of ['env -C tar sudo -i cat agent-keys/one.key', 'sudo -u tar -i cat agent-keys/one.key', 'nice -n 5 sudo -i cat agent-keys/one.key', 'env -u grep sudo -i cat agent-keys/one.key', 'flock -w ls x sudo -i cat agent-keys/one.key', 'env A=/bin/ls sudo -i cat agent-keys/one.key', 'env -u env sudo -i cat agent-keys/one.key', 'env --chdir tar sudo -i cat agent-keys/one.key', 'nice -n ls env -C tar sudo -i cat agent-keys/one.key']) assert.ok(isRefused(line), line)
  })
  it('is not read behind a reader that stands where the program stands, whatever stands in front of it', () => {
    for (const line of ['env grep sudo -i .', 'nice -n 5 grep su -l .', 'sudo grep sudo -i .', 'env A=b rg runuser -l .', 'timeout 5 grep sudo -i .', 'flock x grep su -l .', 'taskset 1 rg su -l .', 'if ls; then grep sudo -i .; fi', '! grep -q sudo -i .', '{ grep su -l .; }', 'find . -name a -exec grep su -l {} +']) assert.equal(isRefused(line), false, line)
    assert.deepEqual(foldersGivenInFront(['env', '-C', 'tar', 'sudo', '-i', 'ls']), [null, 'tar', null, null, '~', null])
    assert.deepEqual(foldersGivenInFront(['sudo', '-u', 'stdbuf', '-i', 'grep', 'su', '-l', '.']).slice(4), [null, null, null, null])
    assert.deepEqual(foldersGivenInFront(['env', 'grep', 'sudo', '-i', '.']), [null, null, null, null, null])
  })
  it('is not read from a word of the command that looks like the option', () => {
    for (const line of ['sudo ls -i agent-keys/one.key', 'sudo cat -- -i agent-keys/one.key', 'sudo grep -i x a.txt']) assert.equal(isRefused(line), line.includes('agent-keys') ? isRefused(line.replace('sudo ', '')) : false, line)
  })
})

describe('a command that chroot starts in the root it is given', () => {
  it('is judged in that root, whether the options of chroot stand in front of it or not', () => {
    for (const root of [HOME, `${HOME}/`]) for (const text of GUARDED) for (const options of ['', '--userspec alice:staff ', '--groups a,b ', '--userspec=alice ', '-u alice ', '-g staff ', '-G a,b ', '--user alice ']) assert.ok(isRefused(`chroot ${options}${root} ${text}`), `${options}${root} ${text}`)
  })
  it('is let through where the root is another folder', () => {
    // A search that starts at the root folder reads the whole disk, the folder of the keys with it.
    for (const root of ['/', '/made-up/other', `${HOME}/work`]) for (const text of [...GUARDED, ...PLAIN]) assert.equal(isRefused(`chroot ${root} ${text}`), root === '/' && text === 'grep -r x .', `${root} ${text}`)
  })
})
