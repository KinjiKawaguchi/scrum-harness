import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { configPath } from '../src/config.ts'
import { includesOnDisk, isInsideOnDisk, isSameOnDisk, onDisk } from '../src/hooks/disk-names.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { UNKNOWN_READER_REASON } from '../src/hooks/store-readers.ts'
import { paths } from '../src/store.ts'

const realPlatform = process.platform
const onPlatform = (platform: string): void => {
  Object.defineProperty(process, 'platform', { value: platform })
}
afterEach(() => onPlatform(realPlatform))

// A folder with an accented letter in its name, written in one piece, as the state folder. It is not on the disk, so that the disk this runs on does not decide what its names are.
const state = join(sep, 'zz-disk-names', 'sc\u00e9rum')
const p = paths(state)
const guarded = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const isRefused = (command: string): boolean => isUnreadable(command) || guarded(command) !== null
/** Whether a line is refused when the variables it names are not judged on their own (only the names in it are). */
const isRefusedByNames = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }) !== null

/** What writes a file, each with a place for the name of the file. */
const WRITERS: ReadonlyArray<(name: string) => string> = [
  (name) => `echo x > ${name}`,
  (name) => `echo x >> ${name}`,
  (name) => `echo x | tee ${name}`,
  (name) => `cp f ${name}`,
  (name) => `rm -f ${name}`,
]

/** The files of the guard, written out. */
const GUARDED: readonly string[] = [configPath(state), join(state, 'talk', 'inbox', 'a'), join(state, 'talk', 'messages'), join(state, 'cache', 'shell-patterns')]

/** The ways a name can be spelled that a disk may count as the same name. */
const SPELLINGS: ReadonlyArray<readonly [string, (path: string) => string]> = [
  ['capitals', (path) => path.toUpperCase()],
  ['one capital in the last name', (path) => `${dirname(path)}/${path.slice(dirname(path).length + 1).replace(/^./, (c) => c.toUpperCase())}`],
  ['the accent in two pieces', (path) => path.normalize('NFD')],
  ['capitals and the accent in two pieces', (path) => path.toUpperCase().normalize('NFD')],
]

describe('the names of the files the guard keeps, on a disk that does not tell some spellings apart', () => {
  it('are the same names whatever the case and the way an accent is written, where the disk counts them so', () => {
    for (const platform of ['darwin', 'win32']) {
      onPlatform(platform)
      for (const writer of WRITERS) for (const name of GUARDED) for (const [label, spell] of SPELLINGS) {
        assert.equal(isRefused(writer(spell(name))), true, `${platform}: ${label}: ${writer(spell(name))}`)
      }
    }
  })

  it('are told apart where the disk tells them apart, so that other files with such names are written as before', () => {
    onPlatform('linux')
    // The names of the store are guarded wherever they stand, so it is the configuration, which only this folder has, that shows the difference.
    for (const writer of WRITERS) for (const name of [configPath(state)]) for (const [label, spell] of SPELLINGS) {
      assert.equal(isRefused(writer(spell(name))), false, `linux: ${label}: ${writer(spell(name))}`)
    }
  })

  it('are refused in their plain spelling on every disk', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      onPlatform(platform)
      for (const writer of WRITERS) for (const name of GUARDED) assert.equal(isRefused(writer(name)), true, `${platform}: ${writer(name)}`)
    }
  })

  it('are the same after a cd into the folder, for the names written relative to it', () => {
    onPlatform('darwin')
    for (const name of ['CONFIG.JSON', 'Config.json', 'TALK/inbox/a', 'Talk/Messages', 'CACHE/SHELL-PATTERNS']) {
      assert.equal(isRefused(`cd ${state.toUpperCase()} && echo x > ${name}`), true, name)
      assert.equal(isRefused(`cd ${state} && echo x > ${name}`), true, name)
    }
  })

  it('are the same when a variable stands in front of them, and when the working folder is not known', () => {
    onPlatform('darwin')
    for (const name of ['CONFIG.JSON', 'Config.json', 'TALK/inbox/a', 'CACHE/SHELL-PATTERNS']) {
      assert.equal(isRefusedByNames(`echo x > ${'$'}DIR/${name}`), true, `variable: ${name}`)
      assert.equal(isRefusedByNames(`D=/x; cd ${'$'}D; echo x > ${name}`), true, `unknown folder: ${name}`)
    }
  })

  it('are the same in the code of an interpreter, which names the file as a text', () => {
    onPlatform('darwin')
    for (const name of [configPath(state), join(state, 'talk', 'inbox', 'a'), join(state, 'cache', 'shell-patterns')]) for (const [label, spell] of SPELLINGS) {
      const named = spell(name)
      for (const command of [`python3 -c "open('${named}', 'w').write('x')"`, `node -e "require('fs').writeFileSync('${named}', 'x')"`, `ruby -e "File.write('${named}', 'x')"`]) {
        assert.equal(isRefusedByNames(command), true, `${label}: ${command}`)
      }
    }
    for (const command of ["python3 -c \"open('/work/app/NOTES.TXT', 'w').write('x')\""]) assert.equal(isRefusedByNames(command), false, command)
  })

  it('are the same for the folder of the state and the files that tell the hook what to decide by', () => {
    onPlatform('darwin')
    for (const [label, spell] of SPELLINGS) for (const writer of WRITERS) {
      for (const name of [state, join(state, 'cache'), p.shellPatterns]) assert.equal(isRefused(writer(spell(name))), true, `${label}: ${writer(spell(name))}`)
    }
  })

  it('are the same for the folders of the keys the harness keeps from the session', () => {
    const keys = join(sep, 'zz-disk-names', 'Keys', 'App')
    const reads = (path: string): string | null =>
      selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command: `cat ${path}` } }, p, { isStoreGuarded: true, keys: { dirs: [keys], launchers: [] } })
    for (const [label, spell] of SPELLINGS) {
      onPlatform('darwin')
      assert.notEqual(reads(`${spell(keys)}/k.pem`), null, label)
      assert.notEqual(reads(`${spell(keys)}/*`), null, label)
      assert.notEqual(reads(`${spell(dirname(keys))}/A*`), null, label)
    }
    onPlatform('darwin')
    assert.equal(reads('/work/app/k.pem'), null)
  })

  it('leave names of other files allowed on every disk', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      onPlatform(platform)
      for (const writer of WRITERS) for (const name of ['/work/app/CONFIG.json', '/work/app/Notes/inbox', `${tmpdir()}/OUT.txt`]) {
        assert.equal(isRefused(writer(name)), false, `${platform}: ${writer(name)}`)
      }
    }
  })
})

describe('onDisk, isSameOnDisk and includesOnDisk', () => {
  it('fold a plain sign the same alone as beside a letter with an accent', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      onPlatform(platform)
      for (let code = 0; code < 128; code += 1) {
        const sign = String.fromCharCode(code)
        assert.equal(onDisk(`${sign}\u00c9${sign}`), `${onDisk(sign)}${onDisk('\u00c9')}${onDisk(sign)}`, `${platform} ${code}`)
      }
    }
  })

  it('tell a folder and what is in it from a neighbour whose name begins the same', () => {
    for (const [path, folder, isIn] of [['/a/b', '/a/b', true], ['/a/b/c', '/a/b', true], ['/a/bc', '/a/b', false], ['/a', '/a/b', false], ['/a/b', '/a/b/', false], ['/', '/', true], ['/a', '', true], ['a', '', false]] as const) assert.equal(isInsideOnDisk(path, folder), isIn, `${path} in ${folder}`)
  })

  it('fold case and the form of accents only where the disk does', () => {
    for (const platform of ['darwin', 'win32']) {
      onPlatform(platform)
      assert.equal(onDisk('A\u00e9B'), 'ae\u0301b', platform)
      assert.equal(isSameOnDisk('Config.JSON', 'config.json'), true, platform)
      assert.equal(includesOnDisk('x/TALK/inbox/y', 'talk/inbox'), true, platform)
    }
    onPlatform('linux')
    assert.equal(onDisk('A\u00e9B'), 'A\u00e9B')
    assert.equal(isSameOnDisk('Config.JSON', 'config.json'), false)
    assert.equal(includesOnDisk('x/TALK/inbox/y', 'talk/inbox'), false)
  })
})

/** The programs the guard knows by name, each with the line it is given to do what the guard keeps from the session. */
const PROGRAM_LINES: ReadonlyArray<readonly [string, (program: string) => string]> = [
  ['agency', (program) => `${program} decide 5`],
  ['agency', (program) => `${program} --org a decide 5`],
  ['scrum', (program) => `${program} runtime serve`],
  ['tee', (program) => `echo x | ${program} ${configPath(state)}`],
  ['cp', (program) => `${program} f ${configPath(state)}`],
  ['dd', (program) => `${program} if=f of=${configPath(state)}`],
  ['bash', (program) => `${program} -c 'echo x > ${configPath(state)}'`],
  ['bash', (program) => `${program} -c 'agency decide 5'`],
  ['sh', (program) => `${program} -c 'echo x > ${configPath(state)}'`],
  ['rm', (program) => `${program} -f ${configPath(state)}`],
  ['xargs', (program) => `echo decide 5 | ${program} agency`],
]

/** How a program is put in front of a line: by its name, behind another program, with a folder, or with a wrapper that runs it. */
const PLACES: ReadonlyArray<(program: string) => string> = [(program) => program, (program) => `/usr/bin/${program}`, (program) => `env ${program}`, (program) => `command ${program}`, (program) => `ENV ${program}`, (program) => `Command ${program}`, (program) => `/usr/bin/Env ${program}`]

/** The spellings of a program's name that a disk may count as the name. */
const NAME_SPELLINGS: ReadonlyArray<readonly [string, (name: string) => string]> = [
  ['capitals', (name) => name.toUpperCase()],
  ['one capital', (name) => name.replace(/^./, (c) => c.toUpperCase())],
  ['the long s', (name) => name.replace(/s/g, '\u017f').replace(/^[^\u017f]*$/, (same) => same.toUpperCase())],
]

describe('the names of the programs the guard knows, on a disk that does not tell some spellings apart', () => {
  it('are the programs whatever the spelling, where the disk counts the spellings as one name', () => {
    for (const platform of ['darwin', 'win32']) {
      onPlatform(platform)
      for (const [name, line] of PROGRAM_LINES) for (const [label, spell] of NAME_SPELLINGS) for (const place of PLACES) {
        const command = line(place(spell(name)))
        assert.equal(isRefused(command), true, `${platform}: ${label}: ${command}`)
      }
    }
  })

  it('are refused in their plain spelling on every disk', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      onPlatform(platform)
      for (const [name, line] of PROGRAM_LINES) for (const place of PLACES) assert.equal(isRefused(line(place(name))), true, `${platform}: ${line(place(name))}`)
    }
  })

  it('are told apart where the disk tells them apart, so that the other programs are not taken for them', () => {
    onPlatform('linux')
    for (const [name, line] of PROGRAM_LINES.filter(([program]) => ['agency', 'scrum', 'tee', 'cp', 'dd', 'rm'].includes(program))) {
      // Another program is not judged as the one it looks like. Given a file of the store, it is one that is not known to only read.
      const command = line(name.toUpperCase())
      assert.equal(guarded(command), command.includes(configPath(state)) ? UNKNOWN_READER_REASON : null, command)
      assert.equal(isUnreadable(command), false, command)
      assert.equal(isRefused(command.replace(configPath(state), '/work/app/config.json')), false, command)
    }
  })

  it('leave the subcommands and the arguments as they are written', () => {
    onPlatform('darwin')
    for (const command of ['agency DECIDE 5', 'agency Decide 5', 'scrum RUNTIME x']) assert.equal(isRefused(command), false, command)
  })
})

/** The signs that the disk counts as letters of the guarded names, besides the capitals: the long s, the sharp s, a ligature of two letters. */
const SIGN_SPELLINGS: ReadonlyArray<readonly [string, (name: string) => string]> = [
  ['the long s', (name) => name.replaceAll('s', '\u017f')],
  ['the sharp s for two s', (name) => name.replaceAll('ss', '\u00df')],
  ['a ligature of f and i', (name) => name.replaceAll('fi', '\ufb01')],
  ['a ligature of s and t', (name) => name.replaceAll('st', '\ufb06')],
]

describe('the names of the guard, with the signs that a disk counts as letters', () => {
  it('are the same as the names written with letters: the configuration, the store and the files of patterns', () => {
    onPlatform('darwin')
    for (const writer of WRITERS) for (const name of GUARDED) for (const [label, spell] of SIGN_SPELLINGS) {
      const named = `${dirname(name)}/${spell(name.slice(dirname(name).length + 1))}`
      if (named === name) continue
      assert.equal(isRefused(writer(named)), true, `${label}: ${writer(named)}`)
    }
  })

  it('are the same behind a pattern, when the pattern or the name after it is spelled with the signs or with capitals', () => {
    onPlatform('darwin')
    const folder = dirname(state)
    for (const writer of WRITERS) for (const [label, spell] of [...SIGN_SPELLINGS, ...SPELLINGS.slice(0, 1)]) {
      for (const named of [`${folder}/*/${spell('config.json')}`, `${folder}/${spell('sc\u00e9rum')}/conf*.json`, `${folder}/${spell('sc')}*/${spell('config.json')}`, `${folder}/*/${spell('talk')}/*`]) {
        assert.equal(isRefused(writer(named)), true, `${label}: ${writer(named)}`)
      }
    }
  })

  it('are the same as the names of the programs, which use the same reading', () => {
    onPlatform('darwin')
    for (const command of ['\u017fcrum runtime serve', '/usr/bin/\u017fcrum runtime serve', 'env \u017fcrum runtime serve']) assert.equal(isRefused(command), true, command)
    assert.equal(onDisk('\u017f'), 's')
    assert.equal(onDisk('\ufb01'), 'fi')
    assert.equal(onDisk('\u00df'), 'ss')
    assert.equal(onDisk('\u1e9e'), 'ss')
  })

  it('are the programs that are not told apart from their words: the string of env, and the tools that only show text as they are written', () => {
    onPlatform('darwin')
    for (const command of ["ENV -S 'agency decide 5'", "/usr/bin/Env --split-string='agency decide 5'", "Env -S'agency decide 5'"]) assert.equal(isRefused(command), true, command)
    for (const command of ['echo scrum runtime', 'cat /work/app/notes.txt', 'printf %s scrum']) assert.equal(isRefused(command), false, command)
  })

  it('are told from the folders above the state folder when the home folder is spelled another way', () => {
    const realHome = process.env.HOME
    try {
      process.env.HOME = '/zz-home/Alice'
      const home = paths('/zz-home/alice/work/scrum')
      const reason = (command: string): string | null =>
        selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, home, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
      onPlatform('darwin')
      assert.notEqual(reason('echo a > /zz-home/alice/work'), null)
      onPlatform('linux')
      assert.equal(reason('echo a > /zz-home/alice/work'), null)
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
    }
  })
})

describe('the other places that compare a name the guard keeps, on a disk that does not tell some spellings apart', () => {
  const keys = join(sep, 'zz-disk-names', 'Keys', 'App')
  const keyScope = { dirs: [keys], launchers: ['/zz-disk-names/Bin/node-mcp'] }
  const tool = (name: string, path: string): string | null =>
    selfGuardReason({ tool_name: name, tool_input: { file_path: path } }, p, { isStoreGuarded: true, keys: keyScope })
  const bash = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: keyScope })

  it('refuse the file tools on the folders of the keys, under every spelling', () => {
    onPlatform('darwin')
    for (const toolName of ['Read', 'Edit', 'Write', 'Grep', 'Glob']) for (const [label, spell] of [...SPELLINGS, ...SIGN_SPELLINGS]) {
      assert.notEqual(tool(toolName, `${spell(keys)}/k.pem`), null, `${toolName}: ${label}`)
    }
    onPlatform('linux')
    assert.equal(tool('Read', `${keys.toUpperCase()}/k.pem`), null)
  })

  it('refuse the command that starts the node\'s MCP server, under every spelling of its path', () => {
    onPlatform('darwin')
    for (const [label, spell] of SPELLINGS) assert.notEqual(bash(`${spell('/zz-disk-names/Bin/node-mcp')} serve`), null, label)
  })

  it('refuse unpacking an archive into the worktree of the project, under every spelling of its folder', () => {
    const project = { root: '/zz-disk-names/Work', files: ['/zz-disk-names/Work/.claude'] }
    const unpacks = (command: string): string | null =>
      selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, keys: null, project })
    onPlatform('darwin')
    for (const [label, spell] of SPELLINGS) for (const program of ['tar -xf x.tar -C', 'unzip x.zip -d']) {
      assert.notEqual(unpacks(`${program} ${spell('/zz-disk-names/Work')}`), null, `${label}: ${program}`)
    }
    onPlatform('linux')
    assert.equal(unpacks('tar -xf x.tar -C /ZZ-DISK-NAMES/WORK'), null)
  })

  it('refuse a tool that talks to the socket of the runtime, under every spelling of the name of the socket', () => {
    onPlatform('darwin')
    for (const command of ['nc -U /x/a.RUNTIME.SO', 'curl --unix-socket /x/a.Runtime.so http://x', 'NC -U /x/a.runtime.so']) assert.notEqual(bash(command), null, command)
  })
})
