import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { NAMES_OUTPUT } from '../src/hooks/download-outputs.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { TOOL_RUNS } from '../src/hooks/tool-runs.ts'
import { TRANSFER_PROGRAMS } from '../src/hooks/transfer-lines.ts'
import { paths } from '../src/store.ts'

/** A command that a tool is given to run gets the answer of that command. Lines are only judged; none is run. */

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'tool-runs-')))
const HARNESS = join(ROOT, 'scrum')
const WORK = join(ROOT, 'app')
for (const folder of [join(HARNESS, 'talk'), WORK]) mkdirSync(folder, { recursive: true })
/** Both parts of the hook: a line that cannot be read is refused before its paths are judged. */
const reason = (command: string): string | null => isUnreadable(command) ? 'unreadable' : selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })

/**
 * What the guard refuses as a line of its own, and an ordinary command. The first is refused only where it is read as a command, so a line that
 * gets a reason with it was read as one; the second names a file of the harness.
 */
const RUN_ONLY = 'scrum runtime start'
const KEPT = `rm ${HARNESS}/config.json`
const PLAIN = 'echo done'

/** For each tool, lines that hand it `@` to run. */
const LINES: Readonly<Record<string, readonly string[]>> = {
  aria2c: ['aria2c -o a.iso --on-download-complete="@" http://h/a', 'aria2c -o a.iso --on-download-start "@" http://h/a', 'aria2c -o a.iso --on-download-comp="@" http://h/a', 'aria2c -o a.iso --user-agent="x\non-download-complete=@" http://h/a'],
  wget2: ['wget2 -O a.iso --use-askpass="@" http://h/a'],
  wget: ['wget -O a.iso --use-askpass="@" http://h/a', 'wget -O a.iso -e "use_askpass=@" http://h/a', 'WGET_ASKPASS="@" wget -O a.iso --ask-password http://h/a', 'export WGET_ASKPASS="@"', 'wget -O a.iso -e "Use-AskPass=@" http://h/a', 'wget2 -O a.iso --use-askpass="@" http://h/a'],
  'yt-dlp': [
    'yt-dlp -o a.mp4 --exec "@" http://h/a', 'yt-dlp -o a.mp4 --exec="@" http://h/a', 'yt-dlp -o a.mp4 --exec "after_move:@" http://h/a', 'yt-dlp -o a.mp4 --exec-before-download "@" http://h/a',
    'yt-dlp -o a.mp4 --use-postprocessor "Exec:exec_cmd=@" http://h/a', 'yt-dlp -o a.mp4 --netrc-cmd "@" http://h/a', 'yt-dlp -o a.mp4 --alias zz "--exec \'@\'" --zz http://h/a',
    'yt-dlp -o a.mp4 --downloader "@" http://h/a', 'yt-dlp -o a.mp4 --external-downloader "m3u8:@" http://h/a', 'yt-dlp -o a.mp4 --ffmpeg-location "@" http://h/a',
    'yt-dlp -o a.mp4 --downloader aria2c --downloader-args "aria2c:--on-download-complete=\'@\'" http://h/a', 'yt-dlp -o a.mp4 --use-postprocessor "ExecAfterDownload:exec_cmd=@" http://h/a',
    // Without the name of a downloader, or for the default one, the words go to whichever is used.
    'yt-dlp -o a.mp4 --downloader-args "default:--on-download-complete=\'@\'" http://h/a', 'yt-dlp -o a.mp4 --downloader-args "--on-download-complete=\'@\'" http://h/a',
  ],
  rclone: ['rclone copyurl --password-command "@" http://h/a a.iso', 'RCLONE_PASSWORD_COMMAND="@" rclone copyurl http://h/a a.iso', 'rclone copyurl --metadata-mapper "@" http://h/a a.iso', 'rclone lsf --sftp-ssh "@" r:', 'rclone lsf ":sftp,ssh=\'@\':p"', 'RCLONE_CONFIG_MINE_SSH="@" rclone lsf mine:', 'rclone copy --name-transform "all,command=@" a b',
    'rclone rc --loopback core/command command=lsf arg=r: opt=\'{"password-command":"@"}\'',
    'rclone rc --loopback core/command --json \'{"command":"lsf","arg":["r:"],"opt":{"sftp-ssh":"@"}}\''],
  gh: ['GH_PATH="@" gh release download -p a -O a.iso'],
  ftp: ['ftp h <<E\nget a "|@"\nE', 'ftp -o "|@" http://h/a', 'printf "!@\n" | ftp h'],
  tnftp: ['tnftp h <<E\nget a "|@"\nE', 'tnftp -o "|@" http://h/a'],
  lftp: ['lftp -e "!@" h', 'lftp --execute="!@" h', 'lftp -c "set sftp:connect-program \'@\'; ls"', 'lftp -c "set connect-program \'@\'"', 'lftp -c "shell @"', 'lftp -c "ls | @"', 'lftp -c "set cmd:at-exit \'!@\'"', 'lftp -c "mirror --on-change=\'!@\' a b"', 'lftp -c "mirror --on-change \'!@\' a b"'],
  smbclient: ['smbclient //h/s <<E\n!@\nE'],
  rsync: ['rsync -e "@" h:a b', 'rsync --rsh="@" h:a b', 'rsync --rsync-path="@" h:a b', 'RSYNC_RSH="@" rsync h:a b', 'RSYNC_SHELL="@" rsync h::a b', 'RSYNC_CONNECT_PROG="@" rsync h::a b', 'export RSYNC_RSH="@"; rsync h:a b', 'env RSYNC_RSH="@" rsync h:a b', 'rsync -e"@" h:a b'],
  scp: ['scp -S "@" h:a b', 'scp -D "@" h:a b', 'SSH_SK_HELPER="@" scp h:a b', 'scp -o "ProxyCommand=@" h:a b'],
  sftp: ['sftp -S "@" h:a b', 'sftp -D "@" h', 'sftp -o "ProxyCommand=@" h:a b'],
}

const filled = (line: string, command: string): string => line.replaceAll('@', command)

describe('every download and transfer tool that the guard knows', () => {
  it('is in the table of what tools run', () => {
    const known = [...NAMES_OUTPUT.keys(), ...TRANSFER_PROGRAMS.keys(), 'wget2', 'scp', 'rsync']
    assert.deepEqual(known.filter((tool) => !TOOL_RUNS.has(tool)), [])
  })
  for (const [tool, lines] of Object.entries(LINES)) {
    it(`gives a command that it is given the answer of that command: ${tool}`, () => {
      for (const line of lines) for (const command of [RUN_ONLY, KEPT]) assert.notEqual(reason(filled(line, command)), null, filled(line, command))
    })
    it(`lets an ordinary command through: ${tool}`, () => {
      for (const line of lines) assert.equal(reason(filled(line, PLAIN)), null, line)
    })
  }
  it('is refused where the line does not show what it runs', () => {
    for (const line of ['rsync -e "$X" h:a b', 'rsync -e "$(cat notes)" h:a b', 'scp -o "ProxyCommand=$X" h:a b', 'yt-dlp -o a.mp4 --exec "$X" http://h/a', 'RSYNC_RSH="$X" rsync h:a b']) assert.notEqual(reason(line), null, line)
  })
  it('lets a value of a variable through behind a command that is written out', () => {
    for (const line of ['rsync -e "ssh -p $PORT" h:a b', 'rsync -e "ssh -i $HOME/k" h:a b', 'scp -o "ProxyCommand=ssh -W %h:%p $JUMP" h:a b']) assert.equal(reason(line), null, line)
  })
})
