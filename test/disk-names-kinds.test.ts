import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { basename, dirname, join, sep } from 'node:path'
import { configPath } from '../src/config.ts'
import { isUnreadable } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { patternReaches } from '../src/hooks/pattern-reach.ts'
import { paths } from '../src/store.ts'

const realPlatform = process.platform
const onPlatform = (platform: string): void => {
  Object.defineProperty(process, 'platform', { value: platform })
}
afterEach(() => onPlatform(realPlatform))

// The folders are not on the disk, so that the disk this runs on does not decide what their names are.
const state = join(sep, 'zz-kinds', 'scrum')
const p = paths(state)
const keys = join(sep, 'zz-kinds', 'Keys', 'App')
const project = { root: '/zz-kinds/Work', files: ['/zz-kinds/Work/.claude'] }
const scope = { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keys], launchers: [] }, project, refusesUnknownTargets: true }
const refuses = (command: string, over: Partial<typeof scope> = {}, home = p): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, home, { ...scope, ...over }) !== null
const target = configPath(state)

describe('what changes the folder the guard judges a name in', () => {
  /** The spellings of the shell's own commands that the shell does not take for them, and the ways to put them behind another program. */
  const NOT_THE_SHELLS: readonly string[] = ['CD', 'Cd', 'PUSHD', 'Popd', '/usr/bin/CD', '/usr/bin/cd', '/bin/pushd', 'COMMAND cd', 'ENV cd', 'NICE cd', 'TIME cd', 'env cd', 'nice cd', 'nohup cd', 'timeout 5 cd', 'sudo cd', 'xargs cd']
  const SHELLS_OWN: readonly string[] = ['cd', 'pushd', 'command cd', 'builtin cd', 'time cd', '! cd']

  it('is the folder that cd, pushd and popd go to, as written by themselves or behind the shell\'s own words, and no other spelling or program', () => {
    for (const platform of ['darwin', 'linux']) {
      onPlatform(platform)
      for (const mover of NOT_THE_SHELLS) for (const away of ['/work/app', '/elsewhere']) {
        assert.equal(refuses(`cd ${state}; ${mover} ${away}; echo x > config.json`), true, `${platform}: ${mover}`)
      }
      for (const mover of SHELLS_OWN) {
        assert.equal(refuses(`cd /work/app; ${mover} /work/app; echo x > config.json`), false, `${platform}: ${mover}`)
        assert.equal(refuses(`cd /work/app; ${mover} ${state}; echo x > config.json`), true, `${platform}: ${mover}`)
      }
    }
  })
})

describe('a folder the guard cannot tell', () => {
  const messages = join(state, 'talk', 'messages')
  const UNKNOWN_MOVES: readonly string[] = ['CD /elsewhere', 'ENV cd /elsewhere', 'EVAL true', 'Source x', 'Trap x EXIT', 'true']
  const WRITES: readonly ((where: string) => string)[] = [(where) => `echo x > ${where}`, (where) => `rm -rf ${where}`, (where) => `tee ${where}`]

  it('is judged as the last folder the reading knew is too, so a name guarded only by where it is stays guarded', () => {
    for (const platform of ['darwin', 'linux']) {
      onPlatform(platform)
      for (const move of UNKNOWN_MOVES) {
        for (const [folder, name] of [[messages, 'a'], [join(state, 'talk'), 'messages'], [dirname(state), basename(state)]] as const) {
          for (const write of WRITES) {
            const line = `cd ${folder}; ${move}; ${write(name)}`
            assert.equal(refuses(line), true, `${platform}: ${line}`)
          }
        }
      }
    }
  })

  it('is judged the same when the word that makes it unknown comes after the write, and when no folder was given before', () => {
    for (const move of ['EVAL true', 'Source x', 'CD /elsewhere']) {
      assert.equal(refuses(`cd ${messages}; echo x > a; ${move}`), true, move)
      assert.equal(refuses(`${move}; echo x > ${join(messages, 'a')}`), true, move)
    }
  })

  it('keeps the folder of a key and of a worktree guarded by where it is, in the last known folder too', () => {
    const WRITES_ONLY: readonly ((where: string) => string)[] = [(where) => `echo x > ${where}`, (where) => `cp x ${where}`]
    const READS_TOO: readonly ((where: string) => string)[] = [...WRITES_ONLY, (where) => `cat ${where}`]
    const PLACES: ReadonlyArray<readonly [string, string, typeof READS_TOO]> = [
      [dirname(keys), `${basename(keys)}/k.pem`, READS_TOO],
      [keys, 'k.pem', READS_TOO],
      [join(project.root, 'sub'), '../.claude/settings.json', WRITES_ONLY],
      [dirname(project.root), `${basename(project.root)}/.claude/settings.json`, WRITES_ONLY],
    ]
    for (const platform of ['darwin', 'linux']) {
      onPlatform(platform)
      for (const move of UNKNOWN_MOVES) for (const [folder, name, uses] of PLACES) for (const use of uses) {
        const line = `cd ${folder}; ${move}; ${use(name)}`
        assert.equal(refuses(line), true, `${platform}: ${line}`)
      }
    }
  })

  it('leaves a line allowed whose last known folder is not guarded', () => {
    for (const move of UNKNOWN_MOVES) for (const write of WRITES) assert.equal(refuses(`cd /work/app; ${move}; ${write('notes.txt')}`), false, `${move} ${write('notes.txt')}`)
  })
})

describe('what lets a line through is compared with the name as it is written', () => {
  it('lets through the tools that only show their words, and none of their spellings that a disk counts as the same', () => {
    onPlatform('darwin')
    for (const tool of ['echo', 'printf', 'cat']) assert.equal(refuses(`${tool} scrum runtime`), false, tool)
    for (const tool of ['ECHO', 'Echo', 'PRINTF', 'Cat']) assert.equal(refuses(`${tool} scrum runtime`), true, tool)
    for (const tool of ['ECHO', 'Echo']) assert.equal(refuses(`${tool}() { "${'$'}@"; }; ${tool} agency decide 5`), true, tool)
  })

  it('does not take the words behind a program that is not known for text', () => {
    onPlatform('darwin')
    for (const name of ['SOMETHING', 'Something']) assert.equal(refuses(`${name} agency decide 5`), true, name)
  })
})

describe('a pattern, matched with the names as they are written and as the disk takes them', () => {
  const reaches = (pattern: string, name: string): boolean => patternReaches(pattern, [name], [])

  it('reaches a name that a negated class or a range of it matches by the case of the letters, which folding changes', () => {
    onPlatform('darwin')
    for (const klass of ['[^C]', '[!C]', '[^A-Z]', '[!A-Z]', '[A-z]', '[^0-9]', '[a-c]']) {
      assert.equal(reaches(`/zz-kinds/scrum/${klass}onfig.json`, target), true, klass)
    }
    assert.equal(reaches('/zz-kinds/scrum/[x]onfig.json', target), false)
  })

  it('reaches a name that has letters that fold into more or fewer characters, however the pattern counts them', () => {
    onPlatform('darwin')
    const NAMES: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['\u30d7\u30ed', ['?\u30ed', '[\u30d7]\u30ed', '*\u30ed', '\u30d7?']],
      ['caf\u00e9', ['caf?', 'caf[\u00e9]', 'ca*', 'caf*']],
      ['stra\u00dfe', ['stra?e', 'stra[\u00df]e', 'stra*e', 'stra??e']],
    ]
    for (const [folder, patterns] of NAMES) for (const pattern of patterns) {
      assert.equal(reaches(`/zz-kinds/${pattern}/config.json`, `/zz-kinds/${folder}/config.json`), true, `${pattern} in ${folder}`)
    }
    assert.equal(reaches('/zz-kinds/a[A-z]b/config.json', '/zz-kinds/a_b/config.json'), true)
  })

  it('does not reach a name that no reading of the pattern matches', () => {
    onPlatform('darwin')
    assert.equal(reaches('/zz-kinds/caf?/config.json', '/zz-kinds/cafe/x/config.json'), false)
    assert.equal(reaches('/zz-kinds/zz?/config.json', '/zz-kinds/cafe/config.json'), false)
  })
})

describe('a pattern in one folder and capitals in another', () => {
  it('reaches a guarded path whose folders need both readings', () => {
    onPlatform('darwin')
    const NAMES: ReadonlyArray<readonly [string, string]> = [['caf?', 'caf\u00e9'], ['caf[\u00e9]', 'caf\u00e9'], ['stra?e', 'stra\u00dfe'], ['stra[\u00df]e', 'stra\u00dfe'], ['?\u30ed', '\u30d7\u30ed']]
    for (const [pattern, folder] of NAMES) for (const [front, back] of [['UP', 'up'], ['up', 'UP']] as const) for (const file of ['config.json', 'CONFIG.json']) {
      assert.equal(patternReaches(`/zz-kinds/${front}/${pattern}/${file}`, [`/zz-kinds/${back}/${folder}/config.json`], []), true, `${front} ${pattern} ${file}`)
    }
  })
})

describe('the names of programs in the places where a match refuses a line, under the spellings a disk counts as the same', () => {
  const LINES: readonly string[] = [
    `echo x | XARGS AGENCY`,
    `echo decide | Xargs agency`,
    `HASH -p /x/agency decide`,
    `ENABLE -f /x/a.so a`,
    `Shopt -s expand_aliases`,
    `echo "open('${target}', 'w')" | PYTHON3`,
    `PYTHON3 <<'EOF'\nopen('${target}', 'w').write('x')\nEOF\n`,
    `find ${state} -name x -exec TEE {} \\;`,
    `find ${state} -name x -exec CP f {} \\;`,
    `FLOCK /tmp/l agency decide 5`,
    `TASKSET -c 0 agency decide 5`,
    `CHROOT /x agency decide 5`,
    `PARALLEL agency decide {} ::: 5`,
    `parallel AGENCY decide {} ::: 5`,
    `SSH host agency decide 5`,
    `Sudo agency decide 5`,
    `NOHUP agency decide 5`,
    `TIMEOUT 5 agency decide 5`,
    `Nice -n 1 agency decide 5`,
    `bash -c 'AGENCY decide 5'`,
    `GIT checkout evil -- /zz-kinds/Work/.claude/settings.json`,
    `TAR -xf x.tar -C /zz-kinds/Work`,
    `UNZIP x.zip -d /zz-kinds/Work`,
    `echo x | TEE ${target}`,
    `BWRAP --bind a b sort -o ${target} f`,
    `TIMEOUT 5 sort -o ${target} f`,
    `TASKSET 1 sort -o ${target} f`,
    `RUNCON t sort -o ${target} f`,
    `CHROOT / sort -o ${target} f`,
    `echo x | parallel AGENCY`,
    `echo x | parallel BASH`,
    `echo runtime | xargs CLI.TS`,
    `node src/CLI.ts runtime x`,
    `ECHO "import x; x.y('${target}')" | python3`,
    `BWRAP --bind /a /b tee ${target}`,
    `TIMEOUT 5 tee ${target}`,
    `FLOCK /tmp/l tee ${target}`,
    `TASKSET 0x1 tee ${target}`,
    `TASKSET -c 0 tee ${target}`,
    `CHROOT /x tee ${target}`,
    `RUNCON t tee ${target}`,
    `noglob TEE ${target}`,
    `nocorrect TEE ${target}`,
    `noglob PYTHON3 -c "open('${target}', 'w')"`,
    `FLOCK /tmp/l -c 'echo x > ${target}'`,
    `RG --pre 'AGENCY decide 5' x`,
    `SORT --compress-program 'AGENCY decide 5' x`,
    `RSYNC -e 'AGENCY decide 5' a b:c`,
    `TAR -I 'AGENCY decide 5' -cf x y`,
    `GMAKE SHELL='AGENCY decide 5' x`,
    `SSH host 'echo x > ${target}'`,
    `GREP -r ${join(keys, '..')} x`,
    `CP -r ${join(keys, '..')} /work/app`,
    `PYTHON3 -c "open('${target}', 'w').write('x')"`,
    `ECHO "open('${target}', 'w')" | python3`,
    `cd /work/app; SOURCE ./x.sh; echo x > config.json`,
    `cd /work/app; EVAL 'true'; echo x > config.json`,
    `SCRUM runtime serve`,
    `/usr/bin/SCRUM runtime serve`,
  ]

  it('are refused, as the same line with the program written in small letters is', () => {
    for (const line of LINES) {
      onPlatform('darwin')
      assert.equal(refuses(line), true, `darwin: ${line}`)
    }
  })

  it('are not refused on a disk that tells them apart, for the programs that run another one and have no other reason to be refused', () => {
    onPlatform('linux')
    for (const line of [`FLOCK /tmp/l agency decide 5`, `Nice -n 1 agency decide 5`, `TASKSET -c 0 true`]) assert.equal(refuses(line), line.includes('agency'), line)
  })
})
