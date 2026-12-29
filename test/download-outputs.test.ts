import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { foldersOfTool, NAMES_OUTPUT } from '../src/hooks/download-outputs.ts'
import { ARIA2C, YT_DLP } from '../src/hooks/download-settings.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { transferLines, transferTexts } from '../src/hooks/transfer-lines.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'download-outputs-')))
const HARNESS = join(ROOT, 'scrum')
const ELSEWHERE = join(ROOT, 'app')
for (const folder of [join(HARNESS, 'talk'), ELSEWHERE]) mkdirSync(folder, { recursive: true })
const reasonIn = (cwd: string, command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })

/** What a tool writes: `open` where the line does not say the name, `away` the same into the folder `@`, and `named` with an output that the line names. */
type Lines = { readonly open: string; readonly away: string; readonly named: string }
const LINES: Readonly<Record<string, Lines>> = {
  aria2c: { open: 'aria2c http://h/a', away: 'aria2c -d @ http://h/a', named: 'aria2c --follow-torrent=false --follow-metalink=false -o a.iso http://h/a' },
  axel: { open: 'axel http://h/a', away: 'axel -o @ http://h/a', named: 'axel -o a.iso http://h/a' },
  curl: { open: 'curl -OJ http://h/a', away: 'curl --output-dir @ -OJ http://h/a', named: 'curl -o a.iso http://h/a' },
  gh: { open: 'gh release download', away: 'gh release download --dir @', named: 'gh release download -p a -O a.iso' },
  http: { open: 'http --download http://h/a', away: 'http --download http://h/a -o @/config.json', named: 'http --download http://h/a -o a.iso' },
  https: { open: 'https -d h/a', away: 'https -d h/a -o @/config.json', named: 'https -d h/a -o a.iso' },
  'lwp-download': { open: 'lwp-download http://h/a', away: 'lwp-download http://h/a @', named: 'lwp-download http://h/a a.iso' },
  rclone: { open: 'rclone copyurl http://h/a . -a', away: 'rclone copyurl http://h/a @ -a', named: 'rclone copyurl http://h/a a.iso' },
  wget: { open: 'wget --content-disposition http://h/a', away: 'wget --content-disposition -P @ http://h/a', named: 'wget -O a.iso http://h/a' },
  xh: { open: 'xh -d http://h/a', away: 'xh -d http://h/a -o @/config.json', named: 'xh -d http://h/a -o a.iso' },
  xhs: { open: 'xhs -d h/a', away: 'xhs -d h/a -o @/config.json', named: 'xhs -d h/a -o a.iso' },
  'yt-dlp': { open: "yt-dlp -o '%(id)s.%(ext)s' http://h/a", away: "yt-dlp -o '@/%(id)s.%(ext)s' http://h/a", named: 'yt-dlp -o a.mp4 http://h/a' },
}

describe('every download tool that the guard knows', () => {
  it('has its lines here', () => {
    assert.deepEqual(Object.keys(LINES).sort(), [...NAMES_OUTPUT.keys()].sort())
  })
  for (const [program, { open, away, named }] of Object.entries(LINES)) {
    it(`is refused in the folder of the harness where the line does not name the output: ${program}`, () => {
      const way = NAMES_OUTPUT.get(program) as string
      for (const line of [open, away.replace('@', HARNESS), away.replace('@', '.')]) assert.notEqual(reasonIn(HARNESS, line), null, line)
      if (program !== 'curl') assert.ok(reasonIn(HARNESS, open)?.includes(way), reasonIn(HARNESS, open) ?? '')
      assert.notEqual(reasonIn(ELSEWHERE, away.replace('@', HARNESS)), null)
    })
    it(`is let through where it writes elsewhere, or under a name of its own: ${program}`, () => {
      for (const line of [away.replace('@', '/tmp/x'), named]) assert.equal(reasonIn(HARNESS, line), null, line)
      for (const line of [open, named, away.replace('@', '.')]) assert.equal(reasonIn(ELSEWHERE, line), null, line)
    })
  }
})

const folders = (line: string, isMoreGiven = false): readonly string[] => {
  const [program = '', ...words] = line.split(' ')
  return foldersOfTool(program, words, isMoreGiven).map(({ place, isBelowToo }) => (isBelowToo ? `${place}/*` : place))
}
const table = (rows: readonly (readonly [string, readonly string[]])[]): void => {
  for (const [line, places] of rows) assert.deepEqual(folders(line), places, line)
}

describe('the file that yt-dlp adds what it prints to', () => {
  it('is judged as a file that the line writes', () => {
    const lines = (file: string): readonly string[] => [`yt-dlp --print-to-file id ${file} http://h/a`, `yt-dlp --print-to id ${file} http://h/a`, `yt-dlp -o a.mp4 --print-to-file 'video:%(id)s' ${file} http://h/a`]
    for (const line of lines(join(HARNESS, 'config.json'))) assert.notEqual(reasonIn(ELSEWHERE, line), null, line)
    for (const line of lines(`'${HARNESS}/%(id)s'`)) assert.notEqual(reasonIn(ELSEWHERE, line), null, line)
    for (const line of lines('/tmp/x/list.txt')) assert.equal(reasonIn(ELSEWHERE, line), null, line)
    assert.notEqual(reasonIn(ELSEWHERE, `yt-dlp -P ${HARNESS} --print-to-file id config.json http://h/a`), null)
    assert.notEqual(reasonIn(ELSEWHERE, `yt-dlp -P home:${HARNESS} --print-to-file id config.json http://h/a`), null)
    assert.equal(reasonIn(ELSEWHERE, 'yt-dlp --print-to-file id list.txt http://h/a'), null)
  })
})

describe('the settings of a download tool', () => {
  it('are judged as its options where the line writes them', () => {
    const lines = (folder: string): readonly string[] => [
      `echo dir=${folder} > ~/.aria2/aria2.conf; aria2c http://h/a`, `echo dir=${folder} > c; aria2c --conf-path=c http://h/a`, `echo dir=${folder} > c; aria2c --conf-path c http://h/a`, `printf 'http://h/a\\n  dir=${folder}\\n  out=a' > l; aria2c -i l`, `printf 'http://h/a\\n  dir=${folder}\\n' | aria2c -i -`,
      `aria2c -i- <<E\nhttp://h/a\n  dir=${folder}\nE`, `aria2c --input-file=- <<< 'http://h/a\n dir = x\n dir=${folder}'`,
      `echo "-o '${folder}/%(id)s'" > ~/.config/yt-dlp/config; yt-dlp http://h/a`, `echo '-P ${folder} -o "%(id)s"' > c; yt-dlp --config-locations c http://h/a`, `printf '# a\\n-P ${folder}\\n-o %%(id)s\\n' > yt-dlp.conf; yt-dlp http://h/a`,
      `printf '# a\\n-o "%%(id)s"\\n-P\\n${folder}\\n' > yt-dlp.conf; yt-dlp http://h/a`, `echo '-s -P ${folder} -o "%(id)s"' > yt-dlp.conf; yt-dlp http://h/a`,
      `aria2c -i- <<E\nhttp://h/a\n  dir=${folder}\n  dry-run=true\nhttp://h/b\n  dir=/tmp/x\nE`, `aria2c --dry-run -i- <<E\nhttp://h/a\n  dir=${folder}\n  dry-run=false\nE`,
    ]
    for (const line of lines(HARNESS)) assert.notEqual(reasonIn(ELSEWHERE, line), null, line)
    for (const line of lines('/tmp/x')) assert.equal(reasonIn(ELSEWHERE, line), null, line)
    // A file that the line writes and the tool does not read, and a tool that is given none.
    for (const line of [`echo dir=${HARNESS} > c; aria2c --conf-path=d http://h/a`, `echo dir=${HARNESS} > c; aria2c -d /tmp/x http://h/a`, `echo '-P ${HARNESS}' > c; yt-dlp http://h/a`]) assert.equal(reasonIn(ELSEWHERE, line), null, line)
  })
})

describe('the options that a file of settings gives', () => {
  const table = (options: (words: readonly string[], texts: readonly string[]) => readonly (readonly string[])[], rows: readonly (readonly [string, readonly string[]])[]): void => {
    for (const [text, words] of rows) assert.deepEqual(options([], [text]), [words], text)
  }
  it('are the lines of `aria2c`, but for those with which less is written', () => {
    table(ARIA2C.options, [['a\\n dir=x', ['--dir=x']], ['dry-run=true\ndir=x', ['--dir=x']], ['dry-run=false', ['--dry-run=false']], ['follow-torrent=false', []]])
  })
  it('are the words of `yt-dlp`, but for remarks and those with which less is written', () => {
    table(YT_DLP.options, [['a b', []], ['# -P a\n-o b', ['-o', 'b']], ['-s -o b', ['-o', 'b']], ['-o %%(id)s', ['-o', '%%(id)s', '-o', '%(id)s']]])
  })
})

describe('a file that `tftp` fetches', () => {
  it('gets the answer of its name, which the line shows', () => {
    for (const line of [
      'tftp h -c get config.json', 'tftp h 69 -c get a/config.json', 'tftp -v h -vc get h:config.json', 'tftp h -c get h:/a/config.json', 'tftp h -c get [::1]:config.json', 'tftp h -c get x config.json', 'tftp h -c get a b config.json', 'tftp h -c g config.json',
      "tftp h <<< 'get config.json'", "printf 'binary\\nget x config.json\\n' | tftp h", 'tftp h <<E\nget a\nget config.json\nE',
    ]) {
      assert.notEqual(reasonIn(HARNESS, line), null, line)
      assert.equal(reasonIn(ELSEWHERE, line), null, line)
    }
    for (const line of ['tftp h -c get a.iso', 'tftp h -c get a b c', "tftp h <<< 'get config.json a.iso'", 'tftp h', 'tftp h < list', 'fetch-list | tftp h', "tftp h <<< 'status'"]) assert.equal(reasonIn(HARNESS, line), null, line)
  })
  it('is read from the words behind `-c`, which are one command', () => {
    const written = (line: string): readonly string[] => transferLines('tftp', transferTexts('tftp', line.split(' '))).map((one) => one.replace('rsync -a handed:over ', ''))
    const rows: readonly (readonly [string, readonly string[]])[] = [
      ['h -c get a/b', ["'b'"]], ['h -vc get a', ["'a'"]], ['h -c g a', ["'a'"]], ['h -c get a b', ["'b'"]], ['h -c get a/x b/y c', ["'x'", "'y'", "'c'"]], ['h -c get h:a', ["'a'"]], ['h -c get [::1]:a', ["'a'"]], ['h -c get a*', ["'a*'"]], ['h get a', []], ['-m ascii h', []],
    ]
    for (const [line, places] of rows) assert.deepEqual(written(line), places, line)
  })
})

describe('the folder of a download', () => {
  it('is the one of the line where no output and no other folder is named', () => {
    table([
      ['aria2c u', ['./*']], ['aria2c -x 16 -s16 u', ['./*']], ['aria2c -d out u', ['out/*']], ['aria2c -dout u', ['out/*']], ['aria2c --dir=out u', ['out/*']], ['aria2c -d $D u', ['$D/*', './*']], ['aria2c -d out -d $D u', ['out/*', '$D/*', './*']], ['aria2c -d a -d b u', ['a/*', 'b/*']],
      ['axel -an 4 u', ['.']], ['axel -', ['.']], ['axel -ao out u', ['out']], ['http -bd u', ['.']], ['http -qd u', ['.']], ['xh -xd u', ['.']], ['http --down u', ['.']], ['http -do a u', ['a']], ['http --download --outp=a u', ['a']], ['lwp-download -s u', ['.']], ['lwp-download -a u out', ['out']], ['lwp-download u $D', ['$D', '.']],
      ['rclone -v copyurl http://h/a out -a', ['out']], ['rclone copyurl http://h/a r:out', []], ['rclone copyurl http://h/a :local:out', ['out']], ['rclone copyurl http://h/a :local,a=b:out', ['out']], ['rclone copyurl --urls l out', ['l/*', 'out/*']],
    ])
  })
  it('is one with folders of its own where a list is given or may be fetched, and an output that is named does not count then', () => {
    const off = '--follow-torrent=false --follow-metalink=false'
    table([
      ['aria2c -o a u', ['a', './*']], ['aria2c -d out -o a u', ['out/a', 'out/*']], ['aria2c --follow-torrent=false -o a u', ['a', './*']], ['aria2c --follow-metalink=false -o a u', ['a', './*']], [`aria2c ${off} --follow-torrent=mem -o a u`, ['a', './*']],
      [`aria2c ${off} -o a u`, ['a']], [`aria2c ${off} u`, ['.']], [`aria2c ${off} -d out -o a u`, ['out/a']], [`aria2c ${off} -d $D -o a u`, ['$D/a']], [`aria2c ${off} -d out u`, ['out']],
      [`aria2c ${off} -i l`, ['./*']], [`aria2c ${off} -Z -o a u v`, ['a', './*']], [`aria2c ${off} -d out -T a`, ['out/*']], [`aria2c ${off} -Ml -d out -o a`, ['out/a', 'out/*']],
    ])
  })
  it('may still be the one of the line where an unknown option may take the next one for its value', () => {
    table([['aria2c --made-up -d out u', ['out/*', './*']], ['aria2c -x -d out u', ['out/*', './*']], ['aria2c --made-up=1 -d out u', ['out/*']], ['aria2c --made-up= -d out u', ['out/*']], ['aria2c -x1 -d out u', ['out/*']], ['aria2c --made-up 1 -d out u', ['out/*']]])
  })
  it('is none where nothing is written', () => {
    table([['aria2c', []], ['aria2c --dry-run u', []], ['aria2c -S a.torrent', []], ['aria2c -d out', []], ['http u', []], ['xh -b u', []], ['yt-dlp u', []], ['yt-dlp -P out u', []], ['yt-dlp -s -o %(id)s u', []], ['yt-dlp -j -o %(id)s u', []], ['lwp-download', []], ['rclone copy a b', []], ['ls a', []]])
  })
  it('counts where an option that writes nothing is off, undone or without effect', () => {
    table([['aria2c --dry-run=false u', ['./*']], ['aria2c --dry-run=true u', []], ['aria2c --dry-run=false --dry-run=true u', ['./*']], ['aria2c -Sfalse -T a', ['./*']], ['aria2c -Strue -T a', []], ['aria2c -S -i l', ['./*']], ['yt-dlp -s --no-simulate -o %(id)s u', ['.']], ['yt-dlp -j --no-simulate -o %(id)s u', ['.']]])
  })
  it('is each that an option names, where it may stand more than once', () => {
    table([['yt-dlp -P home:a -P temp:b -o %(id)s u', ['a/.', 'b/.']], ['yt-dlp -o a/%(id)s -o thumbnail:b/%(id)s u', ['a/', 'b/']], ['yt-dlp -nP out -o %(id)s u', ['out/.']]])
  })
  it('is the fixed part in front of a template', () => {
    table([['yt-dlp -o %(id)s u', ['.']], ['yt-dlp -o a/b%(id)s u', ['a/']], ['yt-dlp -o %(up)s/%(id)s u', ['./*']], ['yt-dlp -P home:out -o %(id)s u', ['out/.']], ['yt-dlp -P out -o /a/%(id)s u', ['/a/']], ['yt-dlp -P out -o a.mp4 u', ['out/a.mp4']], ['yt-dlp -o thumbnail:a/%(id)s u', ['a/']], ['yt-dlp -o 100%%.mp4 u', []]])
  })
  it('counts for the words that `xargs` gives', () => {
    for (const program of ['axel', 'lwp-download']) assert.deepEqual([folders(program), folders(program, true)], [[], ['.']], program)
    assert.deepEqual([folders('aria2c'), folders('aria2c', true)], [[], ['./*']])
    assert.deepEqual(folders('aria2c --follow-torrent=false --follow-metalink=false -o a', true), ['a', '.'])
  })
})
