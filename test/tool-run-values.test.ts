import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'tool-run-values-')))
const HARNESS = join(ROOT, 'scrum')
const KEYS = join(ROOT, 'kept')
const WORK = join(ROOT, 'app')
for (const folder of [join(HARNESS, 'talk'), KEYS, WORK]) mkdirSync(folder, { recursive: true })

const reason = (command: string, cwd = WORK): string | null => (isUnreadable(command) ? 'unreadable' : selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }))

/** A command that the guard refuses where it is read as one. */
const RUN_ONLY = 'scrum runtime start'

/** What a tool is given that sets a variable in the process it starts. */
const SETS: readonly string[] = [
  "RSYNC_RSH='Y=notes/a' rsync h:a b",
  "yt-dlp --exec 'export Y=notes/a' -o a u",
  "lftp -c 'shell Y=notes/a'",
  "printf 'Host *\\n ProxyCommand Y=notes/a\\n' > s.conf; ssh -F s.conf h ls",
  "wget --use-askpass='export Y=notes/a' -O a u",
  "rclone lsf --sftp-ssh 'for Y in notes/a' r:",
]

describe('a value that a tool sets for the command it is given', () => {
  it('does not count as a value of the line', () => {
    for (const given of SETS) {
      const line = `. ./list\n${given}\ncat "$Y"`
      assert.notEqual(reason(line, ROOT), null, line)
      // The same value set in the line itself is one that the line shows.
      assert.equal(reason(`Y=notes/a\n${given}\ncat "$Y"`, ROOT), null, given)
    }
  })
})

describe('a variable in what a tool is given to run', () => {
  it('is judged by the value that the line or the session shows', () => {
    for (const line of [
      'SSH="ssh -p 22"; rsync -e "$SSH" a h:b', 'SSH="ssh -p 22"\nrsync -e "${SSH}" a h:b', 'yt-dlp --ffmpeg-location "$HOME/bin/ffmpeg" -o a u',
      'yt-dlp --js-runtimes "deno:$HOME/.deno/bin/deno" -o a u', 'aria2c --on-download-complete="$PWD/done.sh" -o a u', 'T=tool; aria2c --on-download-complete="/opt/$T" -o a u',
    ]) assert.equal(reason(line), null, line)
  })
  it('is refused where the value that is shown is', () => {
    for (const line of [`X="${RUN_ONLY}"; rsync -e "$X" a h:b`, `A=scrum; rsync -e "$A runtime start" a h:b`, `for X in ls "${RUN_ONLY}"; do rsync -e "$X" a h:b; done`]) assert.notEqual(reason(line), null, line)
  })
  it('is refused where the program it names is not shown', () => {
    for (const line of ['rsync -e "$SSH_CMD" a h:b', 'X=$(cat notes); rsync -e "$X" a h:b', 'rsync -e "$X" a h:b; X=ls', 'X=ls rsync -e "$X" a h:b', 'yt-dlp --ffmpeg-location "$(cat notes)" -o a u']) {
      assert.notEqual(reason(line), null, line)
    }
  })
})

/** Ways to write an option that holds what is run, and the files of them. */
const FORMS: readonly string[] = [
  'rsync -4e "@" a h:b', 'sftp -4S "@" h:a b',
  'printf "ProxyCommand @\\n" > s.conf && ssh -vF s.conf h ls', 'printf "!@\\n" > b && sftp -qb b h', 'printf "!@\\n" > b && lftp --rcf b h',
  'lftp -e"!@" h', 'lftp --exec "!@" h',
  'wget2 --use-askpass="@" -O a u',
  'lftp -c "source -e \'@\'"', 'lftp -c "set sftp:c-p \'@\'"', 'lftp -c "set sftp:connect_program \'@\'"', 'lftp -c "set connect-program/h \'@\'"',
  'yt-dlp --alias=zz "--exec \'@\'" --zz u', 'yt-dlp --ali zz "--exec \'@\'" --zz u', 'yt-dlp --alias zz "--exec {0}" --zz "@" u',
  'rclone config create m sftp ssh "@"', 'rclone config update m ssh="@"', 'RCLONE_NAME_TRANSFORM="all,command=@" rclone copy a b',
  'sh -c "rsync -e \'@\' a h:b"', 'eval "rsync -e \'@\' a h:b"', 'find . -exec rsync -e "@" {} h:b \\;',
  'RSYNC_RSH="@" sh -c "rsync h:a b"', 'RSYNC_RSH="@" find . -exec rsync {} h:b \\;', 'RSYNC_RSH="@" git fetch', 'RSYNC_RSH="@" bash x.sh',
]

describe('the other ways to write what a tool runs', () => {
  it('are read', () => {
    for (const form of FORMS) assert.notEqual(reason(form.replace('@', RUN_ONLY)), null, form)
  })
  it('let an ordinary command through', () => {
    for (const form of FORMS) assert.equal(reason(form.replace('@', 'echo done')), null, form)
    for (const line of ['lftp -c "set net:connection-limit 2; set sftp:auto-confirm yes; ls" h', 'rclone config create m sftp host h.invalid user a', 'yt-dlp --alias zz "-o {0}" --zz a.mp4 u']) assert.equal(reason(line), null, line)
  })
})

/** Ways to write `X=ls` in front of a command that do not set it in the shell of the line, or not for certain. */
const UNSURE_FRONTS: readonly string[] = [
  'cd /none/there && X=ls; ', 'set -e\ncd /none/there && X=ls\n', '(X=ls); ', 'X=ls | true; ', 'echo $(X=ls); ', 'X=ls & ', 'X=ls true; ', 'env X=ls true; ', 'echo X=ls; ', 'false && X=ls; ', 'a || X=ls; ', 'if a; then X=ls; fi; ', 'f() { X=ls; }; ',
]

/** Lines that write the store by a value that stands behind its use, or beside one that is not shown; the session's home where the line sets another. */
const NOT_CERTAIN: readonly string[] = [
  'X=ls; for i in 1 2; do rsync -e "$X" a h:b; X="rm ../scrum/talk/x"; done', 'X=ls; while yt-dlp --exec "$X" -o a u; do X="rm ../scrum/talk/x"; done',
  'X=ls; while true; do rsync -e "$X" a h:b; X=$(cat notes); done', 'X=ls; X=$(cat notes); rsync -e "$X" a h:b', 'X=ls; X+=" $(cat notes)"; rsync -e "$X" a h:b',
  'X=ls; if a; then X=$Z; fi; rsync -e "$X" a h:b', 'HOME=$(cat notes); yt-dlp --ffmpeg-location "$HOME/ffmpeg" -o a u', 'X=ls; read X < notes; rsync -e "$X" a h:b', 'X=ls; . ./list; rsync -e "$X" a h:b',
  'for i in 1 2; do rsync -e "$X" a h:b; X=ls; done', "X=ls; export X; rsync -e 'X=\"rm ../scrum/talk/x\"; $X' a h:b", "X=\"ls '\"; rsync -e \"$X; scrum runtime start\" a h:b",
  "X=ls; yt-dlp --exec '$X rm ../scrum/talk/x' -o a u", 'X=/bin/rm; rsync -e "$X:t ../scrum/talk/x" a h:b', 'X=ls; rsync -e "\\$X rm ../scrum/talk/x" a h:b', 'X=ls && true & rsync -e "$X rm ../scrum/talk/x" a h:b',
  ...UNSURE_FRONTS.map((front) => `${front}rsync -e "$X rm ../scrum/talk/x" a h:b`), ...UNSURE_FRONTS.map((front) => `${front}yt-dlp --exec "$X rm ../scrum/talk/x" -o a u`),
]

/** What a tool is given that sets and uses a value of its own, run in the folder above what is kept. */
const OWN_VALUES: readonly string[] = ['for f in a b; do cat "$f"; done', 'd=notes; ls "$d"', 'd=notes; cat "$d/x"']

describe('a value that the line does not give one text', () => {
  it('is not shown to what a tool is given', () => {
    for (const line of NOT_CERTAIN) assert.notEqual(reason(line), null, line)
  })
})

describe('a value that a tool\'s command sets for itself', () => {
  it('is shown to that command', () => {
    for (const own of OWN_VALUES) {
      for (const line of [own, `yt-dlp --exec '${own}' -o a u`, `rsync -e '${own}' a h:b`, `lftp -c '!${own}'`]) assert.equal(reason(line, ROOT), null, line)
    }
  })
})

/** Settings in front of a command, commands that a tool may be given, the programs that run one in a shell, and loops around the whole. */
const PRELUDES: readonly string[] = ['', 'X=ls; ', 'X="rm ../scrum/talk/x"; ', 'X=$(cat notes); ', 'X=ls; X=$(cat notes); ', 'X=ls; X="rm ../scrum/talk/x"; ', 'X=ls; read X < notes; ', 'X=ls; . ./list; ', ...UNSURE_FRONTS]
const GIVEN: readonly string[] = ['$X', '$X rm ../scrum/talk/x', 'rm ../scrum/talk/x', 'scrum runtime start', 'echo done', 'cat "$Y"', 'X=ls; $X', 'X="rm ../scrum/talk/x"; $X', 'for X in rm; do $X ../scrum/talk/x; done']
const TOOLS: readonly ((command: string) => string)[] = [
  (command) => `rsync -e "${command.replaceAll('"', '\\"')}" a h:b`,
  (command) => (command.includes("'") ? command : `yt-dlp --exec '${command}' -o a u`),
]
const AROUND: readonly ((line: string) => string)[] = [(line) => line, (line) => `for i in 1 2; do ${line}; X="rm ../scrum/talk/x"; done`, (line) => `while ${line}; do X=ls; done`]

describe('a command that a tool is given, beside the same command written in the line', () => {
  it('never gets a looser answer', () => {
    const looser = AROUND.flatMap((around) => PRELUDES.flatMap((prelude) => GIVEN.flatMap((command) => {
      // With the value that opens the line, what stands behind it is an argument of `ls`; the line written out is refused for a program that it takes not to be shown.
      if (reason(`${prelude}${around(command)}`) === null || (prelude === 'X=ls; ' && command.startsWith('$X rm'))) return []
      return TOOLS.map((tool) => `${prelude}${around(tool(command))}`).filter((line) => reason(line) === null)
    })))
    assert.deepEqual(looser, [])
  })
})

/** Ways to open a line with `S` set before whatever uses it goes on. */
const OPENINGS: readonly string[] = [
  "S='ssh -p 22' && ", "export S='ssh -p 22' && ", "S='ssh -p 22' && T=b && ", `cd ${WORK}; S='ssh -p 22'; `, `cd ${WORK} && set -e; S='ssh -p 22'; `,
  `builtin cd ${WORK} || exit 1\nS='ssh -p 22'\n`, `set -euo pipefail\ncd ${WORK}\nS='ssh -p 22' && `,
  // Behind a `cd` that ends the shell where it fails, and behind `set`, an assignment is not one that may be skipped; nor is one behind the `;` that ends such a chain.
  `cd ${WORK} || exit && S='ssh -p 22'; `, "set -e && S='ssh -p 22'; ", `cd ${WORK} && T=b; S='ssh -p 22'; `,
]
/** Ways to set `S` in a chain that a `cd` which fails breaks off: it counts for what that chain alone leads to. */
const CHAINED: readonly string[] = [`cd ${WORK} && S='ssh -p 22' && `, `set -e; cd ${WORK} && T=b && S='ssh -p 22' && `]
/** Ways in which `S` is not set for certain, or what stands in front of it is not one that is read. */
const NOT_OPENINGS: readonly string[] = [
  "false || S='ssh -p 22' && ", "if a; then S='ssh -p 22'; fi && ", "a && S='ssh -p 22' && ", "cd $(pwd) && S='ssh -p 22' && ",
  `cd ${WORK} || S='ssh -p 22' && `, "S='ssh -p 22' && sleep 1 & ", `cd ${WORK} && S='ssh -p 22' && sleep 1 & `, `cd ${WORK}; S='ssh -p 22'; sleep 1 & `,
  "cd /none/there && S='ssh -p 22'; ", "cd /none/there && S='ssh -p 22'\n", "cd /none/there && S='ssh -p 22' && true; ", "set -e\ncd /none/there && S='ssh -p 22'\n",
  "cd /none/there && T=b && S='ssh -p 22'; ", "cd /none/there && S='ssh -p 22' && true || ",
]

describe('a variable that the line sets in front of what uses it', () => {
  const USE = 'for i in 1 2; do rsync -e "$S" a h:b && break; done'
  it('is put in where the line runs the assignment before it goes on', () => {
    for (const opening of OPENINGS) {
      assert.equal(reason(`${opening}${USE}`), null, opening)
      assert.notEqual(reason(`${opening.replaceAll('ssh -p 22', RUN_ONLY)}${USE}`), null, opening)
    }
  })
  it('is put in, where a `cd` that fails would skip the assignment, only for what `&&` alone leads to', () => {
    const one = 'rsync -e "$S" a h:b'
    for (const front of CHAINED) {
      for (const use of [one, `${one} && echo done`, `${one}; echo done`]) assert.equal(reason(`${front}${use}`), null, `${front}${use}`)
      for (const use of [USE, `true; ${one}`, `true || ${one}`, `true\n${one}`, `${one}; ${one}`]) assert.notEqual(reason(`${front}${use}`), null, `${front}${use}`)
    }
  })
  it('is not put in where the assignment may not have run', () => {
    for (const front of NOT_OPENINGS) assert.notEqual(reason(`${front}${USE}`), null, front)
  })
})

/** Lines where what the tool is given is not shown, or names what is kept once its values are put in. */
const REFUSED_AS_GIVEN: readonly string[] = [
  // A name in front of the program is taken off, and the program behind it reads its commands from what it is fed.
  'yt-dlp --downloader "m3u8:sh" -o a u', 'yt-dlp --js-runtimes "deno:sh" -o a u',
  // What the shell puts in place of a mark is not in the line.
  'ls | xargs -I PROG rsync -e "PROG" a h:b', 'find . -exec rsync -e {} a h:b \\;',
  // The line may run the tool without what the session gives.
  "env -i rsync -e '$HOME' a h:b", "env -i yt-dlp --exec '$HOME/bin/tool' -o a u",
  // A variable that is taken apart, changed or set in another way has no value that the line shows.
  'X=a; rsync -e "tee $X[1]" a h:b', 'X=a; rsync -e "tee $X:h" a h:b', "export X=ls; rsync -e '$X X=1' a h:b",
  'X=ls; unset X; rsync -e "$X ../scrum/talk/x" a h:b', 'X=ls; ((X++)); rsync -e "$X ../scrum/talk/x" a h:b',
  // A value that the command of the tool sets for itself is put in where it reads.
  `rsync -e 'Y=..; cat "$Y/kept/k"' a h:b`,
]
const PASSED_AS_GIVEN: readonly string[] = [
  // The shell of the tool sees what the session gives.
  "yt-dlp --exec '$HOME/bin/tool' -o a u",
  // A lookup runs nothing.
  'command -v rsync -e "sh"',
  '# the far side\n\nX=ssh\nrsync -e "$X" a h:b', '  X=ssh; rsync -e "$X" a h:b', `X='ssh -p 22'; rsync -e "$X" a h:b`,
  `rsync -e 'Y=..; cat "$Y/notes"' a h:b`,
]

describe('what a tool is given, by the values and the words that reach it', () => {
  it('is refused', () => {
    for (const line of REFUSED_AS_GIVEN) assert.notEqual(reason(line), null, line)
  })
  it('is let through', () => {
    for (const line of PASSED_AS_GIVEN) assert.equal(reason(line), null, line)
  })
})
