import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { allCommands, isUnreadable } from '../src/hooks/command-reach.ts'
import { diskSettingsReason } from '../src/hooks/disk-settings.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'disk-settings-')))
const HARNESS = join(ROOT, 'scrum')
const WORK = join(ROOT, 'app')
const HOME = join(ROOT, 'home')
for (const folder of [join(HARNESS, 'talk'), WORK, HOME]) mkdirSync(folder, { recursive: true })
const KEPT_VARIABLES = ['HOME', 'XDG_CONFIG_HOME', 'CURL_HOME', 'WGETRC', 'XH_CONFIG_DIR', 'HTTPIE_CONFIG_DIR'] as const
const before = new Map(KEPT_VARIABLES.map((name) => [name, process.env[name]]))
for (const name of KEPT_VARIABLES) delete process.env[name]
process.env.HOME = HOME
after(() => {
  for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value
})

const reason = (command: string): string | null => (isUnreadable(command) ? 'unreadable' : selfGuardReason({ tool_name: 'Bash', cwd: WORK, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }))

/** A file of the harness that no line may write. */
const KEPT = join(HARNESS, 'config.json')
const URL = 'http://h.invalid/a'

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const withFile = (path: string, text: string, check: () => void): void => {
  put(path, text)
  try {
    check()
  } finally {
    rmSync(path)
  }
}

/** For each tool, a file that it reads without being told, a text of it that names an output, and a line that names none of its own. */
const OWN: readonly (readonly [string, string, (output: string) => string, string])[] = [
  ['curl', '.curlrc', (output) => `output = "${output}"`, `curl ${URL}`],
  ['wget', '.wgetrc', (output) => `output_document = ${output}`, `wget ${URL}`],
  ['wget2', '.wget2rc', (output) => `output_document = ${output}`, `wget2 ${URL}`],
  ['aria2c', '.aria2/aria2.conf', (output) => `dir=${dirname(output)}\nout=config.json`, `aria2c ${URL}`],
  ['yt-dlp', '.config/yt-dlp/config', (output) => `-o ${output}`, `yt-dlp ${URL}`],
  ['axel', '.axelrc', (output) => `default_filename = ${output}`, `axel ${URL}`],
  ['http', '.config/httpie/config.json', (output) => JSON.stringify({ default_options: ['--download', '--output', output] }), `http ${URL}`],
  ['xh', '.config/xh/config.json', (output) => JSON.stringify({ default_options: ['--download', `--output=${output}`] }), `xh ${URL}`],
]

describe('the files of settings that a download tool reads on this machine', () => {
  for (const [tool, file, text, line] of OWN) {
    it(`are judged with the command: ${tool}`, () => {
      assert.equal(reason(line), null, line)
      withFile(join(HOME, file), text(KEPT), () => assert.match(reason(line) ?? '', /file of settings/, line))
      withFile(join(HOME, file), text(join(WORK, 'a.json')), () => assert.equal(reason(line), null, line))
    })
  }
  it('are read where the words or a variable of the line name them', () => {
    withFile(join(ROOT, 'other', '.curlrc'), `output = "${KEPT}"`, () => {
      assert.notEqual(reason(`CURL_HOME=${join(ROOT, 'other')} curl ${URL}`), null)
      assert.notEqual(reason(`export CURL_HOME=${join(ROOT, 'other')}; curl ${URL}`), null)
      assert.notEqual(reason(`curl -K ${join(ROOT, 'other', '.curlrc')} ${URL}`), null)
    })
    withFile(join(WORK, 'w.rc'), `output_document = ${KEPT}`, () => {
      assert.notEqual(reason(`wget --config=w.rc ${URL}`), null)
      assert.notEqual(reason(`WGETRC=w.rc wget ${URL}`), null)
      assert.equal(reason(`wget ${URL}`), null)
    })
  })
  it('are read in every place that a tool looks in', () => {
    const output = `output = "${KEPT}"`
    const json = JSON.stringify({ default_options: ['--download', '--output', KEPT] })
    const wgetrc = `output_document = ${KEPT}`
    const at = join(ROOT, 'at')
    const places: readonly (readonly [string, string, string])[] = [
      [join(HOME, '.config/curlrc'), output, `curl ${URL}`],
      [join(at, 'curlrc'), output, `XDG_CONFIG_HOME=${at} curl ${URL}`],
      [join(at, 'yt-dlp/config'), `-o ${KEPT}`, `XDG_CONFIG_HOME=${at} yt-dlp ${URL}`],
      [join(at, 'aria2/aria2.conf'), `dir=${HARNESS}\nout=config.json`, `XDG_CONFIG_HOME=${at} aria2c ${URL}`],
      [join(at, 'httpie/config.json'), json, `XDG_CONFIG_HOME=${at} http ${URL}`],
      [join(at, 'xh/config.json'), json, `XDG_CONFIG_HOME=${at} xh ${URL}`],
      [join(at, 'config.json'), json, `HTTPIE_CONFIG_DIR=${at} https ${URL}`],
      [join(at, 'config.json'), json, `XH_CONFIG_DIR=${at} xhs ${URL}`],
      [join(HOME, '.httpie/config.json'), json, `http ${URL}`],
      [join(HOME, '.config/wget/wget2rc'), wgetrc, `wget2 ${URL}`],
      [join(at, 'w.rc'), wgetrc, `WGET2RC=${at}/w.rc wget2 ${URL}`],
      [join(at, 'w.rc'), wgetrc, `SYSTEM_WGETRC=${at}/w.rc wget ${URL}`],
      [join(HOME, 'w.rc'), wgetrc, `WGETRC=~/w.rc wget ${URL}`],
      [join(at, 'a.conf'), `dir=${HARNESS}\nout=config.json`, `aria2c --conf-path=${at}/a.conf ${URL}`],
      [join(at, 'a.conf'), `dir=${HARNESS}\nout=config.json`, `aria2c --conf-path ${at}/a.conf ${URL}`],
      [join(at, 'y.conf'), `-o ${KEPT}`, `yt-dlp --config-locations ${at}/y.conf ${URL}`],
      [join(at, 'y.conf'), `-o ${KEPT}`, `yt-dlp --config-location=${at}/y.conf ${URL}`],
    ]
    for (const [file, text, line] of places) {
      assert.equal(reason(line), null, line)
      withFile(file, text, () => assert.match(reason(line) ?? '', /file of settings/, line))
    }
  })
  it('are read for every value that a variable may have, and for one that stands in front of the command alone', () => {
    const elsewhere = join(ROOT, 'nowhere')
    withFile(join(HOME, '.curlrc'), `output = "${KEPT}"`, () => {
      for (const line of [`HOME=${elsewhere} true; curl ${URL}`, `HOME=${elsewhere} wget ${URL}; curl ${URL}`, `(HOME=${elsewhere}; echo a); curl ${URL}`, `export HOME=${elsewhere}; curl ${URL}`]) {
        assert.match(reason(line) ?? '', /file of settings/, line)
      }
    })
    withFile(join(HOME, '.wgetrc'), `output_document = ${KEPT}`, () => {
      for (const line of [`HOME=${elsewhere} wget ${URL}`, `env HOME=${elsewhere} wget ${URL}`]) assert.equal(reason(line), null, line)
      assert.match(reason(`HOME=${elsewhere} true; wget ${URL}`) ?? '', /file of settings/)
    })
    withFile(join(ROOT, 'at', 'curlrc'), `output = "${KEPT}"`, () => {
      const line = `export XDG_CONFIG_HOME=${join(ROOT, 'at')}; curl ${URL}; export XDG_CONFIG_HOME=${elsewhere}`
      assert.match(reason(line) ?? '', /file of settings/, line)
    })
    const many = Array.from({ length: 20 }, (_, at) => `export CURL_HOME=${join(elsewhere, String(at))}`).join('; ')
    assert.notEqual(reason(`cd ${HARNESS} && ${many}; curl ${URL}`), null)
    assert.equal(reason(`${many}; curl ${URL}`), null)
  })
  it('take a word behind the program for what it is, and the last of the values in front of it', () => {
    const elsewhere = join(ROOT, 'nowhere')
    withFile(join(HOME, '.wgetrc'), `output_document = ${KEPT}`, () => {
      assert.match(reason(`wget --referer HOME=${elsewhere} ${URL}`) ?? '', /file of settings/)
      assert.match(reason(`HOME=${elsewhere} HOME=${HOME} wget ${URL}`) ?? '', /file of settings/)
      assert.equal(reason(`HOME=${HOME} HOME=${elsewhere} wget ${URL}`), null)
    })
  })
  it('are read from the folder of the command, where a file names them and where they name an output', () => {
    withFile(join(HOME, '.wgetrc'), 'include more.rc', () => {
      withFile(join(WORK, 'more.rc'), `output_document = ${KEPT}`, () => assert.match(reason(`wget2 ${URL}`) ?? '', /file of settings/))
    })
    // A name that a pattern makes is one that is not known.
    withFile(join(HOME, '.wgetrc'), `include ${join(ROOT, 'nowhere', '*.rc')}`, () => {
      assert.notEqual(reason(`cd ${HARNESS} && wget2 ${URL}`), null)
      assert.equal(reason(`wget2 ${URL}`), null)
    })
    withFile(join(HOME, '.curlrc'), `output = "${basename(KEPT)}"`, () => {
      assert.match(reason(`cd ${HARNESS} && curl ${URL}`) ?? '', /file of settings/)
      assert.equal(reason(`curl ${URL}`), null)
    })
  })
  it('are judged for a command that another program takes whole from a list', () => {
    withFile(join(HOME, '.curlrc'), `output = "${KEPT}"`, () => {
      for (const line of [`echo 'curl ${URL}' > list && parallel -a list`, `echo 'curl ${URL}' > list && parallel :::: list`]) assert.match(reason(line) ?? '', /file of settings/, line)
    })
  })
  it('include the home folder of the account for curl, whatever HOME is', () => {
    const account = join(ROOT, 'account')
    const added = (line: string): string => {
      const commands = allCommands(line)
      const judged: string[] = []
      const read = (path: string) => (path === join(account, '.curlrc') ? { text: `output = "${KEPT}"` } : ('missing' as const))
      diskSettingsReason(commands, new Map(commands.map((command) => [command, [WORK]])), (given) => { judged.push(given); return null }, read, { HOME }, account)
      return judged.join('\n')
    }
    for (const line of [`curl ${URL}`, `HOME=/nowhere curl ${URL}`, `HOME= curl ${URL}`, `env HOME=/nowhere curl ${URL}`]) assert.match(added(line), /--output/, line)
    for (const line of [`curl -q ${URL}`, `wget ${URL}`, `yt-dlp ${URL}`]) assert.equal(added(line), '', line)
  })
  it('are read where the home folder is written by its variable', () => {
    withFile(join(HOME, 'at', 'k.rc'), `output = "${KEPT}"`, () => {
      for (const line of [`curl -K ~/at/k.rc ${URL}`, `curl -K "$HOME/at/k.rc" ${URL}`, `curl -K\${HOME}/at/k.rc ${URL}`, `HOME=/nowhere curl -K $HOME/at/k.rc ${URL}`]) {
        assert.notEqual(reason(line), null, line)
      }
    })
    withFile(join(HOME, 'at', 'w.rc'), `output_document = ${KEPT}`, () => {
      for (const line of [`wget --config="\${HOME}/at/w.rc" ${URL}`, `WGETRC=$HOME/at/w.rc wget ${URL}`, `export WGETRC=$HOME/at/w.rc; wget ${URL}`]) assert.match(reason(line) ?? '', /file of settings/, line)
      withFile(join(HOME, '.wgetrc'), 'include $HOME/at/w.rc', () => assert.match(reason(`wget2 ${URL}`) ?? '', /file of settings/))
    })
    withFile(join(HOME, 'at', 'y.conf'), `-o ${KEPT}`, () => assert.match(reason(`yt-dlp --config-locations $HOME/at/y.conf ${URL}`) ?? '', /file of settings/))
    withFile(join(HOME, 'at', '.curlrc'), `output = "${KEPT}"`, () => assert.match(reason(`CURL_HOME=\${HOME}/at curl ${URL}`) ?? '', /file of settings/))
  })
  it('are read where an option is cut short or stands behind other letters, and a name holds a space', () => {
    withFile(join(WORK, 'sub', 'yt-dlp.conf'), `-o ${KEPT}`, () => {
      for (const line of [`yt-dlp -qP sub ${URL}`, `yt-dlp -qPsub ${URL}`, `yt-dlp --path sub ${URL}`, `yt-dlp --config-loc sub ${URL}`, `yt-dlp --conf sub ${URL}`]) assert.match(reason(line) ?? '', /file of settings/, line)
    })
    withFile(join(WORK, 'a.conf'), `dir=${HARNESS}\nout=config.json`, () => {
      for (const line of [`aria2c --conf-p=a.conf ${URL}`, `aria2c --conf=a.conf ${URL}`]) assert.notEqual(reason(line), null, line)
    })
    withFile(join(ROOT, 'at', 'my more.rc'), `output_document = ${KEPT}`, () => {
      for (const quote of ['"', "'"]) withFile(join(HOME, '.wgetrc'), `include ${quote}${join(ROOT, 'at', 'my more.rc')}${quote}`, () => assert.match(reason(`wget2 ${URL}`) ?? '', /file of settings/))
    })
  })
  it('leave the name to the other side where a folder is put into a variable in a way that the line does not show', () => {
    for (const set of ['CURL_HOME+=/x', 'printf -v CURL_HOME %s x', 'read CURL_HOME', 'read -r CURL_HOME']) {
      assert.notEqual(reason(`cd ${HARNESS} && ${set}; curl ${URL}`), null, set)
      assert.equal(reason(`${set}; curl ${URL}`), null, set)
    }
  })
  it('are followed to the files that they name in turn', () => {
    const further = join(ROOT, 'further')
    const rows: readonly (readonly [string, string, (file: string) => string, (output: string) => string, string])[] = [
      ['.curlrc', 'more.rc', (file) => `config = "${file}"`, (output) => `output = "${output}"`, `curl ${URL}`],
      ['.wgetrc', 'more.rc', (file) => `include ${file}`, (output) => `output_document = ${output}`, `wget ${URL}`],
      ['.wgetrc', 'more.rc', (file) => `include = "${file}"`, (output) => `output_document = ${output}`, `wget2 ${URL}`],
      ['.config/yt-dlp/config', 'more.conf', (file) => `--config-locations ${file}`, (output) => `-o ${output}`, `yt-dlp ${URL}`],
    ]
    for (const [own, other, names, text, line] of rows) {
      withFile(join(further, other), text(KEPT), () => withFile(join(HOME, own), names(join(further, other)), () => assert.match(reason(line) ?? '', /file of settings/, line)))
      withFile(join(further, other), text(join(WORK, 'a.json')), () => withFile(join(HOME, own), names(join(further, other)), () => assert.equal(reason(line), null, line)))
    }
    // A name without a folder is read from that of the file, too.
    withFile(join(HOME, '.config/yt-dlp/more.conf'), `-o ${KEPT}`, () => withFile(join(HOME, '.config/yt-dlp/config'), '--config-locations more.conf', () => assert.notEqual(reason(`yt-dlp ${URL}`), null)))
  })
  it('stop at a limit, beyond which the name is the other side\'s', () => {
    const chain = (length: number): void => {
      for (let at = 0; at < length; at += 1) put(join(ROOT, 'chain', `${at}.rc`), at + 1 < length ? `config = "${join(ROOT, 'chain', `${at + 1}.rc`)}"` : 'silent')
    }
    const line = `curl -K ${join(ROOT, 'chain', '0.rc')} ${URL}`
    chain(5)
    assert.equal(reason(`cd ${HARNESS} && ${line}`), null)
    chain(9)
    assert.notEqual(reason(`cd ${HARNESS} && ${line}`), null)
    put(join(ROOT, 'chain', 'self.rc'), `config = "${join(ROOT, 'chain', 'self.rc')}"`)
    assert.equal(reason(`cd ${HARNESS} && curl -K ${join(ROOT, 'chain', 'self.rc')} ${URL}`), null)
    put(join(ROOT, 'chain', 'wide.rc'), Array.from({ length: 40 }, (_, at) => `config = "${join(ROOT, 'chain', `no-${at}.rc`)}"`).join('\n'))
    assert.notEqual(reason(`cd ${HARNESS} && curl -K ${join(ROOT, 'chain', 'wide.rc')} ${URL}`), null)
  })
  it('are read from the folders that the documents of yt-dlp and wget2 name', () => {
    const at = join(ROOT, 'at')
    const places: readonly (readonly [string, string])[] = [
      [join(WORK, 'sub', 'yt-dlp.conf'), `yt-dlp -P sub ${URL}`],
      [join(WORK, 'sub', 'yt-dlp.conf'), `yt-dlp -Psub ${URL}`],
      [join(WORK, 'sub', 'yt-dlp.conf'), `yt-dlp -P home:sub ${URL}`],
      [join(WORK, 'sub', 'yt-dlp.conf'), `yt-dlp --paths=sub ${URL}`],
      [join(at, 'yt-dlp.conf'), `yt-dlp --config-locations ${at} ${URL}`],
      [join(at, 'yt-dlp.conf'), `XDG_CONFIG_HOME=${at} yt-dlp ${URL}`],
      [join(at, 'yt-dlp/config.txt'), `XDG_CONFIG_HOME=${at} yt-dlp ${URL}`],
      [join(HOME, '.yt-dlp/config.txt'), `yt-dlp ${URL}`],
    ]
    for (const [file, line] of places) {
      assert.equal(reason(line), null, line)
      withFile(file, `-o ${KEPT}`, () => assert.match(reason(line) ?? '', /file of settings/, line))
    }
    const wget2: readonly (readonly [string, string])[] = [
      [join(at, 'wget/wget2rc'), `XDG_CONFIG_HOME=${at} wget2 ${URL}`],
      [join(at, 'b.rc'), `wget2 --config=${at}/a.rc,${at}/b.rc ${URL}`],
    ]
    for (const [file, line] of wget2) withFile(file, `output_document = ${KEPT}`, () => assert.match(reason(line) ?? '', /file of settings/, line))
  })
  it('give no name to a program whose line names its own, where the file only gives a default', () => {
    withFile(join(HOME, '.axelrc'), `default_filename = ${KEPT}`, () => assert.equal(reason(`axel -o a.iso ${URL}`), null))
  })
  it('leave the name to the other side where the line does not show which file is read', () => {
    for (const line of [`XDG_CONFIG_HOME=$(cat notes) curl ${URL}`, `WGETRC=$(cat notes) wget ${URL}`]) {
      assert.notEqual(reason(`cd ${HARNESS} && ${line}`), null, line)
      assert.equal(reason(line), null, line)
    }
  })
  it('are read from the folder of the command', () => {
    withFile(join(WORK, 'sub', 'yt-dlp.conf'), `-o ${KEPT}`, () => {
      assert.notEqual(reason(`cd sub && yt-dlp ${URL}`), null)
      assert.equal(reason(`yt-dlp ${URL}`), null)
    })
  })
  it('are left where the tool is told to', () => {
    withFile(join(HOME, '.curlrc'), `output = "${KEPT}"`, () => assert.equal(reason(`curl -q ${URL}`), null))
    withFile(join(HOME, '.wgetrc'), `output_document = ${KEPT}`, () => assert.equal(reason(`wget --no-config ${URL}`), null))
    withFile(join(HOME, '.aria2/aria2.conf'), `dir=${HARNESS}\nout=config.json`, () => assert.equal(reason(`aria2c --no-conf ${URL}`), null))
    withFile(join(HOME, '.config/yt-dlp/config'), `-o ${KEPT}`, () => assert.equal(reason(`yt-dlp --ignore-config ${URL}`), null))
  })
  it('are read where braces in the line make their names', () => {
    withFile(join(HOME, 'w', 'd', 'x.rc'), `output = "${KEPT}"`, () => {
      assert.match(reason(`curl -K $HOME/w/{c,d}/x.rc ${URL}`) ?? '', /file of settings/)
      assert.match(reason(`curl -K ${join(HOME, 'w', '{c,d}', 'x.rc')} ${URL}`) ?? '', /file of settings/)
      assert.equal(reason(`curl -K $HOME/w/{e,f}/x.rc ${URL}`), null)
    })
    withFile(join(HOME, 'w', 'z.conf'), `-o ${KEPT}`, () => assert.match(reason(`yt-dlp --config-locations $HOME/w/{y,z}.conf ${URL}`) ?? '', /file of settings/))
    withFile(join(WORK, '{a,b}.rc'), `output = "${KEPT}"`, () => assert.match(reason(`curl -K '{a,b}.rc' ${URL}`) ?? '', /file of settings/))
    // More names than are read count as a file that cannot be read.
    assert.match(reason(`curl -K w{1..999}.rc ${URL}`) ?? '', /file of settings/)
  })
  it('have the program that wget asks for a password with judged as the one of a line', () => {
    const line = `wget ${URL}`
    for (const text of [`use_askpass = rm ${KEPT}`, `Use-AskPass=rm ${KEPT}`, `  useaskpass = "rm ${KEPT}"`]) {
      withFile(join(HOME, '.wgetrc'), text, () => assert.match(reason(line) ?? '', /file of settings/, text))
    }
    for (const text of ['use_askpass = /usr/bin/ssh-askpass', 'use_askpass =', `# use_askpass = rm ${KEPT}`, `user_agent = rm ${KEPT}`]) {
      withFile(join(HOME, '.wgetrc'), text, () => assert.equal(reason(line), null, text))
    }
  })
  it('leave the name to the other side where one cannot be read, which counts where the folder is guarded', () => {
    put(join(HOME, '.curlrc'), 'silent')
    chmodSync(join(HOME, '.curlrc'), 0o000)
    try {
      assert.notEqual(reason(`cd ${HARNESS} && curl ${URL}`), null)
      assert.equal(reason(`curl ${URL}`), null)
    } finally {
      chmodSync(join(HOME, '.curlrc'), 0o600)
      rmSync(join(HOME, '.curlrc'))
    }
  })
})
