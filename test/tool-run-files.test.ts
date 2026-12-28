import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'tool-run-files-')))
const HARNESS = join(ROOT, 'scrum')
const WORK = join(ROOT, 'app')
for (const folder of [join(HARNESS, 'talk'), WORK]) mkdirSync(folder, { recursive: true })

const reason = (command: string): string | null => (isUnreadable(command) ? 'unreadable' : selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }))

/** A command that the guard refuses where it is read as one. */
const RUN_ONLY = 'scrum runtime start'
const URL = 'http://h.invalid/a'
const written = (file: string, text: string, run: string): string => `cat > ${file} <<'E'\n${text}\nE\n${run}`

/** Lines that write a file and give it to a tool, which takes the command in it: settings, and lists of the tool's own commands. */
const FILES: Readonly<Record<string, (command: string) => readonly string[]>> = {
  wget: (command) => [
    written('w.rc', `use_askpass = ${command}`, `wget --config=w.rc -O a ${URL}`),
    written('w.rc', `Use-AskPass = ${command}`, `WGETRC=w.rc wget -O a ${URL}`),
    written('.wgetrc', `use_askpass = ${command}`, `wget -O a ${URL}`),
  ],
  aria2c: (command) => [written('a.conf', `on-download-complete=${command}`, `aria2c --conf-path=a.conf -o a ${URL}`)],
  'yt-dlp': (command) => [written('y.conf', `--exec "${command}"`, `yt-dlp --config-locations y.conf -o a ${URL}`), written('yt-dlp.conf', `--exec "${command}"`, `yt-dlp -o a ${URL}`)],
  ssh: (command) => [
    written('s.conf', `Host *\n  ProxyCommand ${command}`, 'ssh -F s.conf h.invalid ls'),
    written('s.conf', `Match host h exec "${command}"`, 'scp -F s.conf h.invalid:a b'),
    written('s.conf', `Host *\n  KnownHostsCommand=${command}`, 'sftp -F s.conf h.invalid:a b'),
  ],
  rclone: (command) => [written('r.conf', `[m]\ntype = sftp\nssh = ${command}`, 'rclone --config r.conf lsf m:'), written('r.conf', `[m]\nbearer_token_command = ${command}`, 'RCLONE_CONFIG=r.conf rclone lsf m:')],
  lftp: (command) => [
    written('l.rc', `set sftp:connect-program "${command}"`, 'lftp --rcfile=l.rc h.invalid'),
    written('l.rc', `!${command}`, 'lftp -f l.rc'),
    written('l.rc', `!${command}`, 'lftp -c "source l.rc"'),
  ],
  sftp: (command) => [written('b.txt', `!${command}`, 'sftp -b b.txt h.invalid'), written('b.txt', `!${command}`, 'sftp h.invalid < b.txt')],
  ftp: (command) => [written('b.txt', `!${command}`, 'ftp h.invalid < b.txt'), written('.netrc', `machine h.invalid\nmacdef init\n!${command}\n`, 'ftp -N .netrc h.invalid')],
  smbclient: (command) => [written('b.txt', `!${command}`, 'smbclient //h/s < b.txt')],
  rsync: (command) => [
    written('d.conf', `pre-xfer exec = ${command}`, 'rsync --daemon --config=d.conf'),
    written('d.conf', `early exec = ${command}`, 'rsync --daemon --config=d.conf'),
    written('d.conf', `post-xfer exec = ${command}`, 'rsync --daemon --config=d.conf'),
    written('.popt', `rsync alias --zz -e '${command}'`, 'HOME=. rsync --zz h.invalid:a b'),
  ],
  SHELL: (command) => [`SHELL="${command}" ssh h.invalid`, `export SHELL="${command}"; ssh h.invalid`, `SHELL="${command}"; sftp h.invalid`, `env SHELL="${command}" lftp h.invalid`],
}

/** Ordinary lines of the same kinds. */
const ORDINARY: readonly string[] = [
  'SHELL=/bin/zsh ssh h.invalid ls', 'export SHELL=/bin/zsh', 'SHELL=$SHELL ssh h.invalid', 'SHELL=/bin/bash make build',
  // Where no program of the line runs through `SHELL`, what it is set to is not judged.
  'export SHELL=$(which zsh)', 'SHELL=$(which zsh); echo $SHELL', 'SHELL=$(which zsh) make build', 'export SHELL="$(command -v bash)" && npm test',
  'export SHELL=$(which zsh); ssh-add -l', `export SHELL="${RUN_ONLY}"; ls ~/.ssh`,
  'printf "Host *\\n  User a\\n" > s.conf && ssh -F s.conf h.invalid ls', 'ssh -F ~/.ssh/config h.invalid ls', 'sftp -b batch.txt h.invalid', 'printf "put a\\n" > b.txt && sftp -b b.txt h.invalid',
  'rclone --config ~/.config/rclone/rclone.conf lsf r:', 'rclone rc --loopback core/command command=lsf arg=r:', 'echo "exec make" > rc && lftp -f rc', 'git config user.name a && ssh h.invalid ls',
  'ftp h.invalid < list.txt', 'rsync --config=x.conf -a a b',
]

describe('a command that a tool takes from a file of the line', () => {
  for (const [tool, lines] of Object.entries(FILES)) {
    it(`is judged: ${tool}`, () => {
      for (const line of lines(RUN_ONLY)) assert.notEqual(reason(line), null, line)
      for (const line of lines('echo done')) assert.equal(reason(line), null, line)
    })
  }
  it('refuses a shell that the line does not show, where a program of the line runs through it', () => {
    for (const line of ['SHELL=$(cat notes) ssh h.invalid', 'export SHELL=$(cat notes); sftp h.invalid', 'SHELL="$X"; lftp h.invalid']) assert.notEqual(reason(line), null, line)
  })
  it('leaves ordinary lines as they were', () => {
    for (const line of ORDINARY) assert.equal(reason(line), null, line)
  })
})
