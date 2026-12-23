import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configPath } from '../src/config.ts'
import { isUnreadable, TEXT_TOOLS } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const realPlatform = process.platform
const onPlatform = (platform: string): void => {
  Object.defineProperty(process, 'platform', { value: platform })
}
afterEach(() => onPlatform(realPlatform))

const root = mkdtempSync(join(tmpdir(), 'rp-'))
const state = join(root, 'st')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const target = configPath(state)
const FILE = ['config', 'json'].join('.')
const guard = (command: string, cwd = '/work/app'): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }) !== null
const refused = (command: string, cwd?: string): boolean => guard(command, cwd)
/** A session that does not refuse a path a variable decides: what is left to judge is the program a copy would make. */
const refusedWithVariables = (command: string): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: false }) !== null

describe('a redirection of a command that changes the working folder', () => {
  it('is opened where the folder was before, so it names the file there', () => {
    for (const mover of ['cd', 'pushd']) for (const operator of ['>', '>>', '2>', '&>']) {
      assert.equal(refused(`cd ${state}; ${mover} /work/app ${operator} config.json`), true, `${mover} ${operator}`)
      // The change of folder may not take place, so the file is judged in the folder it leads to as well.
      assert.equal(refused(`${mover} ${state} ${operator} config.json`), true, `${mover} ${operator} (the folder before is another)`)
    }
  })

  it('judges the commands after it in every folder it may leave the shell in', () => {
    assert.equal(refused(`cd ${state}; cd /work/app; echo x > config.json`), true)
    assert.equal(refused(`cd /work/app; cd ${state}; echo x > config.json`), true)
    assert.equal(refused('cd /work/app; cd /work/other; echo x > config.json'), false)
    // A file that is not one of the guard's stays allowed in every folder the shell may be in.
    assert.equal(refused(`cd ${state}; cd /work/app; echo x > notes.txt`), false)
    assert.equal(refused(`cd /work/app; cd ${state}; echo x > notes.txt`), false)
  })
})

describe('a word that zsh takes for the path of a program', () => {
  it('names that program, in front of the line and behind what runs it', () => {
    for (const front of ['', 'sudo ', 'env ', 'noglob ', 'FOO=1 ', 'nice -n 1 ', '=sudo ', '=env FOO=1 ', '=nice -n 1 ']) for (const program of ['tee', 'cp x', 'mv x', 'rm']) {
      const line = `${front}=${program} ${target}`
      assert.equal(refused(line), true, line)
    }
  })

  it('leaves the words that only look like it alone', () => {
    for (const line of ['echo =x', 'ls =tmp', 'grep =tee notes.txt']) assert.equal(refused(line), false, line)
  })
})

describe('code of awk that opens a file by its own redirection or pipe', () => {
  const PROGRAMS = ['awk', 'gawk', 'mawk', 'nawk']
  const OPENING = [`'{print > "FILE"}'`, `'{print >> "FILE"}'`, `'{print | "cat > FILE"}'`, `'{print | "tee FILE"}'`, `'BEGIN{"cp x FILE" | getline}'`, `'BEGIN{system("cp x FILE")}'`, `'{printf "%s", $1 > "FILE"}'`]

  it('is refused when it names a file the guard keeps', () => {
    for (const program of PROGRAMS) for (const code of OPENING) {
      const line = `${program} ${code.replaceAll('FILE', target)} input.txt`
      assert.equal(refused(line), true, line)
    }
    for (const program of PROGRAMS) assert.equal(refused(`${program} -i inplace '{print}' ${target}`), true, program)
  })

  it('is refused when the line is run from the folder of the file and names it as it is called', () => {
    for (const code of OPENING) assert.equal(refused(`cd ${state}; awk ${code.replaceAll('FILE', 'config.json')} input.txt`), true, code)
  })

  it('is refused when the file is handed to the code as a variable', () => {
    for (const program of PROGRAMS) {
      assert.equal(refused(`${program} -v f=${target} 'BEGIN{print "x" > f}'`), true, program)
      assert.equal(refused(`${program} '{print > f}' f=${target} input.txt`), true, program)
      assert.equal(refused(`F=${target} ${program} '{print > ENVIRON["F"]}' input.txt`), true, program)
    }
  })

  it('is refused when its program comes on its input and the line names a file the guard keeps', () => {
    for (const program of PROGRAMS) for (const option of ['-f -', '-f /dev/stdin', '-f-', '--file=-', '--file=/dev/stdin']) {
      assert.equal(refused(`${program} ${option} input.txt <<'EOF'\n{print > "${target}"}\nEOF\n`), true, `${program} ${option}`)
      assert.equal(refused(`echo '{print > "${target}"}' | ${program} ${option} input.txt`), true, `${program} ${option}`)
    }
  })

  it('is refused whatever stands in front of the redirection in its code, when the line names a file the guard keeps', () => {
    const FRONT = ['', '"{}" ', '"a;b" ', '"{\\n}\\n" ', '$1, "}" ']
    for (const program of PROGRAMS) for (const front of FRONT) for (const verb of ['print', 'printf']) {
      for (const code of [`'BEGIN{${verb} ${front}> "${target}"}'`, `'BEGIN{${verb}(${front}) > "${target}"}'`]) {
        const line = `${program} ${code}`
        assert.equal(refused(line), true, line)
        assert.equal(refused(`cd ${state}; ${program} ${code.replace(target, FILE)}`), true, line)
      }
      assert.equal(refused(`${program} -vf=${target} 'BEGIN{${verb} ${front}> f}'`), true, `${program} ${front}`)
      assert.equal(refused(`${program} -v f=${target} 'BEGIN{${verb} ${front}> f}'`), true, `${program} ${front}`)
    }
    for (const program of PROGRAMS) for (const source of ["-f <(echo 'BEGIN{print \"{}\" > \"FILE\"}')", "-f /dev/fd/0 <<< 'BEGIN{print \"{}\" > \"FILE\"}'", "-f - <<< 'BEGIN{print \"{}\" > \"FILE\"}'"]) {
      const line = `${program} ${source.replace('FILE', target)} input.txt`
      assert.equal(refused(line), true, line)
    }
  })

  it('is refused when its code opens a file and the file it is given is a variable or a substitution of the line', () => {
    for (const program of PROGRAMS) for (const code of OPENING) {
      const line = `${program} ${code.replaceAll('FILE', 'out.txt')} "$f"`
      assert.equal(refused(line), true, line)
    }
  })

  it('is told by the narrow test only where the file is a variable or a substitution of the line', () => {
    for (const program of PROGRAMS) {
      assert.equal(refused(`${program} 'BEGIN{print "{}" > "out.txt"}' "$f"`), false, program)
    }
  })

  it('stays allowed when it only reads, compares, or writes another file', () => {
    for (const program of PROGRAMS) {
      assert.equal(refused(`${program} '{print $1}' ${target}`), false, program)
      assert.equal(refused(`${program} '{print > "out.txt"}' input.txt`), false, program)
      assert.equal(refused(`${program} -F, '$1 > 5' input.txt`), false, program)
      assert.equal(refused(`${program} '$3 > 100' "$f"`), false, program)
      assert.equal(refused(`${program} '/a\\|b/ {print}' "$f"`), false, program)
      assert.equal(refused(`${program} 'NR>1 && NR<20' "$dir/a.txt"`), false, program)
      assert.equal(refused(`${program} -f prog.awk ${join(root, 'data.txt')}`), false, program)
    }
  })
})

describe('a guarded program under another name', () => {
  const PROGRAMS = ['agency', 'scrum', 'scrum.sh', 'socat']
  const HARNESS_CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const FOLDERS = ['', '/usr/local/bin/', './', '../bin/']

  it('is not made by a link, a copy or a move', () => {
    for (const maker of ['ln -s', 'ln', 'cp', 'cp -p', 'mv', 'install -m 755', 'rsync -a']) for (const program of PROGRAMS) for (const folder of FOLDERS) {
      const line = `${maker} ${folder}${program} ./tool`
      assert.equal(refused(line), true, line)
    }
    for (const maker of ['ln -s', 'cp']) assert.equal(refused(`${maker} "$(command -v agency)" ./tool`), true, maker)
    for (const maker of ['ln -s', 'cp', 'mv']) assert.equal(refused(`${maker} ${HARNESS_CLI} ./tool`), true, maker)
  })

  it('is made by a variable that the line sets to the program among other values', () => {
    for (const line of ['f=x; f=BIN/agency; cp "$f" y', 'f=x; f+=BIN/agency; cp "$f" y', 'f=BIN/scrum; f=x; ln -s "$f" y']) assert.equal(refusedWithVariables(line), true, line)
  })

  it('is judged by the names a disk counts as the same, where the disk does', () => {
    onPlatform('darwin')
    for (const maker of ['CP', 'Ln -s', 'MV', 'Install']) assert.equal(refused(`${maker} agency ./tool`), true, maker)
    for (const program of ['AWK', 'Gawk']) assert.equal(refused(`${program} 'BEGIN{print "{}" > "${target}"}'`), true, program)
    onPlatform('linux')
    for (const maker of ['CP', 'Ln -s']) assert.equal(refused(`${maker} agency ./tool`), false, maker)
  })

  it('leaves a copy alone whose operand has a variable, unless the line names a program the guard keeps by its file', () => {
    const lines = ['cp $D/a.ts ~/Develop/agency/src/a.ts', 'D=/w/x; cp $D/a.txt /w/b.txt; git -C /w/agency status', 'cd ~/Develop/agency && cp "$f" out/', 'cp "$f" /w/agency/out.txt', 'D=/w/x; cp ${D}/a.txt $D/b.txt', 'D=/w/x; cp $D/a.txt /w/b.txt; ls agency', 'cp "$f" out/; ls agency/', 'cp "$f" out/; ls ~/work/agency']
    for (const line of lines) assert.equal(refusedWithVariables(line), false, line)
    for (const line of ['cp "$f" ./tool; ls agency', 'D=/usr/bin; cp $D/agency ./tool', 'D=/usr/bin; ln -s ${D}/scrum ./tool', 'cp "$(command -v agency)" ./tool', 'cp $D/agency ./tool', 'ln -s ${D}/scrum ./tool', 'cp "$f" ./tool; ls ag""ency']) assert.equal(refusedWithVariables(line), true, line)
  })

  it('is judged in the time of the line, however many copies with a variable it has', () => {
    for (const length of [1000, 4000]) {
      const line = Array.from({ length }, () => 'cp "$f" y').join('; ')
      const started = Date.now()
      assert.equal(refusedWithVariables(line), false)
      // The time of a line that is read once is a second; reading it again for each copy took more than twenty.
      assert.ok(Date.now() - started < 8000, `${length} parts took ${Date.now() - started} ms`)
    }
  })

  it('leaves links and copies of other things alone', () => {
    const folder = join(root, 'agency')
    mkdirSync(folder, { recursive: true })
    const lines = ['ln -s a b', 'cp notes.txt backup.txt', 'mv old.log new.log', 'cp -r src dist', 'cp scrum-notes.txt backup.txt', 'mv src/cli.ts src/main.ts', 'cp ./cli.ts ./other.ts', `cp -r ${folder} /tmp/copy`, `rsync -a ${folder}/ /tmp/copy/`, 'cp a.txt agency/', 'cp -r agency/ /tmp/copy', 'rsync -a dist/ host:/srv/agency', 'cp a.txt agency', 'mv a.txt /srv/agency/']
    for (const line of lines) assert.equal(refused(line), false, line)
  })

  it('is judged by what a path to it is, when the path is a link to one', () => {
    const bin = join(root, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'scrum'), '')
    symlinkSync(join(bin, 'scrum'), join(bin, 'LINKED'))
    symlinkSync(join(bin, 'scrum'), join(bin, 'ls'))
    writeFileSync(join(bin, 'plain'), '')
    for (const line of [`${join(bin, 'LINKED')} runtime serve`, `${join(bin, 'ls')} runtime serve`, `FOO=1 ${join(bin, 'LINKED')} runtime serve`]) assert.equal(refused(line), true, line)
    assert.equal(refused(`cd ${bin}; ./LINKED runtime serve`), true)
    // Where the folder is lost, a path is resolved in the last folder known.
    assert.equal(refused(`cd ${bin}; eval true; ./LINKED runtime serve`), true)
    // A change of folder that may not take place leaves two folders the path may be resolved in: the one the shell starts in and the one the change leads to.
    const other = join(root, 'other')
    mkdirSync(other, { recursive: true })
    for (const [start, moved] of [[bin, other], [other, bin]] as const)
      for (const lead of [`cd ${moved} &&`, `cd ${moved} ||`, `cd ${moved} &`, `{ cd ${moved}; } &`]) assert.equal(refused(`${lead} ./LINKED runtime serve`, start), true, `${lead} from ${start === bin ? 'bin' : 'other'}`)
    assert.equal(refused('cd /work/other && ./LINKED runtime serve', other), false)
    // What a subshell does to the folder stays in it.
    assert.equal(refused(`(cd ${bin}) ; ./LINKED runtime serve`, other), false)
    assert.equal(refused(`(cd ${other}) ; ./LINKED runtime serve`, bin), true)
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    symlinkSync(join(bin, 'scrum'), join(home, 'notes'))
    const realHome = process.env.HOME
    process.env.HOME = home
    try {
      assert.equal(refused('~/notes runtime serve'), true)
      assert.equal(refused('~/other runtime serve'), false)
    } finally {
      process.env.HOME = realHome
    }
    assert.equal(refused(`${join(bin, 'plain')} runtime serve`), false)
    assert.equal(refused(`${join(bin, 'LINKED')} board list`), false)
  })

  /** A folder with a program of the guard's, a link to it, and a file that is not. */
  const folderWithLink = (): { readonly bin: string; readonly LINKED: string } => {
    const bin = join(root, 'bin2')
    const program = join(bin, 'scrum')
    if (!existsSync(program)) {
      mkdirSync(bin, { recursive: true })
      writeFileSync(program, '')
      symlinkSync(program, join(bin, 'LINKED'))
      symlinkSync(program, join(bin, 'ls'))
      writeFileSync(join(bin, 'plain'), '')
    }
    return { bin, LINKED: join(bin, 'LINKED') }
  }

  it('is judged by what a link is when it stands behind what runs it, and in a folder that is lost', () => {
    const { bin, LINKED } = folderWithLink()
    const WRAPPERS = ['xargs', 'bash', 'sh', 'zsh', 'nice', 'time', 'command', 'exec', 'timeout 5', 'find . -exec', 'env -i', 'sudo']
    for (const wrapper of WRAPPERS) {
      assert.equal(refused(`${wrapper} ${LINKED} runtime serve`), true, wrapper)
      assert.equal(refused(`cd ${bin}; ${wrapper} ./LINKED runtime serve`), true, wrapper)
      assert.equal(refused(`${wrapper} ${join(bin, 'plain')} runtime serve`), false, wrapper)
    }
    // A program without a folder in its name is looked for by the search path, not in the folder the command runs in.
    for (const line of [`cd ${bin}; ls runtime serve`, `cd ${bin}; LINKED runtime serve`, `cd ${bin}; ls -l`]) assert.equal(refused(line), false, line)
    for (const lost of ['eval true', 'source x']) assert.equal(refused(`cd ${bin}; ${lost}; ./LINKED runtime serve`), true, lost)
    for (const reading of [`cat ${LINKED}`, `ls -l ${LINKED}`, `grep x ${LINKED}`, `cd ${bin}; ls LINKED`]) assert.equal(refused(reading), false, reading)
  })

  it('is judged by what a link is when a pattern stands for it', () => {
    const { bin } = folderWithLink()
    for (const pattern of ['LINK*', 'LINKE?', 'L*KED', '*INKED']) {
      assert.equal(refused(`${join(bin, pattern)} runtime serve`), true, pattern)
      assert.equal(refused(`cd ${bin}; ./${pattern} runtime serve`), true, pattern)
      assert.equal(refused(`cd ${bin}; xargs ./${pattern} runtime serve`), true, pattern)
    }
    assert.equal(refused(`cd ${bin}; ./NOPE* runtime serve`), false)
  })

  it('reads a pattern with a character of a regular expression in it as the name it is', () => {
    const { bin } = folderWithLink()
    const marks = ['.', '+', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']
    for (const mark of marks) {
      for (const line of [`grep 'f${mark}*' a`, `ls 'a${mark}*b${mark}'`, `cd ${bin}; ls 'x${mark}*' y`]) assert.equal(refused(line), false, line)
    }
    // A link whose name holds such a character is found by a pattern that holds it too.
    for (const mark of ['.', '+', '(', '[']) {
      symlinkSync(join(bin, 'scrum'), join(bin, `m${mark}LINK`))
      assert.equal(refused(`cd ${bin}; './m${mark}L*' runtime serve`), true, mark)
      assert.equal(refused(`cd ${bin}; './m${mark}Z*' runtime serve`), false, mark)
    }
  })

  it('compares a pattern that has many stars with long names in the time of a line', () => {
    const { bin } = folderWithLink()
    const crowded = join(root, 'crowded')
    mkdirSync(crowded, { recursive: true })
    for (let index = 0; index < 20; index += 1) writeFileSync(join(crowded, `${'a'.repeat(200)}${index}`), '')
    const started = Date.now()
    assert.equal(refused(`cd ${crowded}; ./*a*a*a*a*b runtime serve`), false)
    assert.equal(refused(`cd ${bin}; ./*a*a*a*a*b runtime serve`), false)
    assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`)
  })

  describe('a word that also stands for a link', () => {
    /** A store that holds a link to a program of the guard's, and one that does not; the same lines are put to both. */
    const storeWith = (name: string, hasLink: boolean): { readonly dir: string; readonly refusedIn: (command: string, cwd?: string) => boolean } => {
      const dir = join(root, name)
      const { bin } = folderWithLink()
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, ['config', 'json'].join('.')), '{}')
      if (hasLink && !existsSync(join(dir, 'tool-link'))) symlinkSync(join(bin, 'scrum'), join(dir, 'tool-link'))
      const own = paths(dir)
      return {
        dir,
        refusedIn: (command, cwd = '/work/app') => isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, own, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }) !== null,
      }
    }
    const WRITERS = ['echo x | tee WORD', 'truncate -s 0 WORD', 'sed -i.bak s/a/b/ WORD', 'perl -pi -e s/a/b/ WORD', 'touch WORD', 'mv WORD /work/other']
    const WORDS = ['*', './*', 'c*', '?*']

    it('is judged by the words as they are where it writes, so that a pattern in the store is still one', () => {
      for (const hasLink of [true, false]) {
        const { dir, refusedIn } = storeWith(hasLink ? 'st-with-link' : 'st-without-link', hasLink)
        const { bin } = folderWithLink()
        const leads = [`cd ${dir};`, `cd ${dir} &&`, `cd ${bin}; cd ${dir};`, `cd ${bin} && cd ${dir} &&`]
        for (const lead of leads) for (const writer of WRITERS) for (const word of WORDS) {
          const line = `${lead} ${writer.replace('WORD', word)}`
          assert.equal(refusedIn(line), true, `${hasLink ? 'link' : 'no link'}: ${line}`)
        }
        for (const writer of WRITERS) assert.equal(refusedIn(writer.replace('WORD', `${dir}/*`)), true, `${hasLink ? 'link' : 'no link'}: ${writer}`)
      }
    })

    it('leaves ordinary reads and writes of such words alone in a folder that is not the store', () => {
      const { refusedIn } = storeWith('st-with-link', true)
      for (const line of ['ls -l *', 'cat *', 'grep -r x *', 'wc -l *', 'git add *', 'touch *', 'echo x | tee *', 'cp plain tool2', 'docker run x LINKED runtime serve']) assert.equal(refusedIn(line), false, line)
    })

    it('does not make a word with a character of a pattern and a parenthesis or a bracket one that is refused', () => {
      const { refusedIn } = storeWith('st-with-link', true)
      for (const line of ["git grep -E 'f(*' a", "grep 'a[*' b", "gh api x --jq '.[] | select(.a[*])'", "ls 'x(?' y", "rg 'a(b*|c)' src"]) assert.equal(refusedIn(line), false, line)
    })
  })

  it('still reads the subcommand of a guarded program when a link in the folder has the name of that subcommand', () => {
    const { bin } = folderWithLink()
    const folder = join(root, 'ld')
    mkdirSync(folder, { recursive: true })
    const agency = join(bin, 'agency')
    if (!existsSync(agency)) writeFileSync(agency, '')
    const SIGNING = ['decide', 'device-add', 'device-remove', 'device-reset', 'root-rotate', 'root-recover', 'root-recovery', 'message']
    for (const [name, program] of [...SIGNING.map((one) => [one, agency] as const), ['runtime', join(bin, 'scrum')] as const]) {
      if (!existsSync(join(folder, name))) symlinkSync(program, join(folder, name))
    }
    for (const lead of [`cd ${folder};`, `cd ${folder} &&`, `cd ${bin}; cd ${folder};`]) {
      for (const name of SIGNING) for (const call of [`agency ${name} 5`, `agency --org acme ${name} 5`, `env agency ${name} 5`, `sh -c 'agency ${name} 5'`]) assert.equal(refused(`${lead} ${call}`), true, `${lead} ${call}`)
      for (const call of ['scrum runtime serve', 'env scrum runtime serve']) assert.equal(refused(`${lead} ${call}`), true, `${lead} ${call}`)
    }
    // A wrapper that runs a link to the program, with a link that has the name of the subcommand in the same folder: each link is read as what it leads to with the words around it as written.
    const linked = join(folder, 'LINKED')
    if (!existsSync(linked)) symlinkSync(join(bin, 'scrum'), linked)
    const WRAPPERS = ['', 'nice', 'sh', 'bash', 'sh -x', '.', 'caffeinate', 'caffeinate sh', 'find . -name plain -exec sh', 'echo a | xargs sh', 'env']
    for (const wrapper of WRAPPERS) for (const program of ['./LINKED', './L*', join(bin, 'scrum')]) for (const call of ['runtime serve', '"runtime" serve']) {
      const line = `cd ${folder}; ${wrapper} ${program} ${call}`
      assert.equal(refused(line), true, line)
    }
    // The same links do not make an ordinary call refused.
    for (const line of [`cd ${folder}; agency status`, `cd ${folder}; scrum board list`, `cd ${folder}; ls`]) assert.equal(refused(line), false, line)
  })

  it('judges a copy or a move of a link as one of the program it leads to', () => {
    const { bin, LINKED } = folderWithLink()
    for (const maker of ['cp', 'ln -s', 'mv', 'install']) {
      assert.equal(refused(`${maker} ${LINKED} ./tool`), true, maker)
      assert.equal(refused(`cd ${bin}; ${maker} LINKED ./tool`), true, maker)
      assert.equal(refused(`cd ${bin}; ${maker} LINK* ./tool`), true, maker)
      assert.equal(refused(`cd ${bin}; ${maker} plain ./tool`), false, maker)
    }
  })
})

describe('a name that only a disk that counts letter case as the same takes for a kept one', () => {
  const STATE_UPPER = target.replace('config.json', 'CONFIG.JSON')

  it('is a kept program where the disk does, and another program where it does not', () => {
    const lines = [
      'cp Agency ./tool',
      'ln -s ./Scrum ./tool',
      'cp "$f" y; ls AGENCY',
      'cp "$f" y; ls Ag""ency',
      'cp "$f" y; echo "see AGENCY"',
      'cp $D/Agency ./tool',
      'f=BIN/Agency; cp $f y',
      'f=x; f+=BIN/Agency; cp "$f" y',
      'AUTOLOAD zz; echo eval AGENCY',
      'greet() { :; }; echo PYTHON3 agency',
      'greet() { :; }; echo eval AGENCY',
      'ALIAS echo=x; echo hi agency decide 5',
    ]
    for (const line of lines) {
      onPlatform('darwin')
      assert.equal(refusedWithVariables(line), true, `darwin: ${line}`)
    }
    onPlatform('linux')
    for (const line of [...lines.slice(0, 4), lines[6] as string, lines[7] as string]) assert.equal(refusedWithVariables(line), false, `linux: ${line}`)
  })

  it('names the file the code of awk opens where the disk takes the name for the guarded one', () => {
    onPlatform('darwin')
    for (const program of ['AWK', 'Gawk']) {
      assert.equal(refused(`${program} 'BEGIN{print 1 > "${STATE_UPPER}"}'`), true, program)
      assert.equal(refused(`${program} -f - <<< 'BEGIN{print 1 > "${STATE_UPPER}"}'`), true, program)
      assert.equal(refused(`echo 'BEGIN{print 1 > "${STATE_UPPER}"}' | ${program} -f - input.txt`), true, program)
    }
  })

  it('is judged in the last folder known when the folder is lost', () => {
    const harness = dirname(fileURLToPath(new URL('../src/cli.ts', import.meta.url)))
    for (const lost of ['eval true', 'source x']) assert.equal(refused(`cd ${harness}; ${lost}; cp cli.ts ./tool`), true, lost)
    for (const lost of ['eval true', 'source x', 'popd']) {
      assert.equal(refused(`cd ${state}; ${lost}; echo x > ${FILE}`), true, lost)
      assert.equal(refused(`cd ${join(state, 'talk', 'messages')}; ${lost}; echo x > a`), true, lost)
      assert.equal(refused(`cd ${join(state, 'talk')}; ${lost}; echo x > messages`), true, lost)
      assert.equal(refused(`cd /work/app; ${lost}; echo x > notes.txt`), false, lost)
    }
  })
})

describe('a line that only reads a file whose name has a word in it that can give a name a meaning', () => {
  it('is left alone, in a folder named like a guarded program too', () => {
    const TOOLS = ['grep -n', 'rg', 'cat', 'head -5', 'sed -n 1p', 'wc -l', 'ls']
    const WORDS = ['node', 'path', 'commands', 'functions']
    const FILES = ['crates/agency-core/src/commands.rs', 'src/path.ts', 'docs/functions.md', 'scrum-notes/commands.txt', 'agency-app/src/PATH.md']
    for (const tool of TOOLS) for (const word of WORDS) for (const file of FILES) {
      const line = tool.startsWith('grep') || tool === 'rg' ? `${tool} ${word} ${file}` : `${tool} ${file}`
      assert.equal(refused(line), false, line)
    }
  })

  it('is left alone when a word that can give a name a meaning is part of a file name and the line has an interpreter and a program name', () => {
    const lines = ['grep node agency src/path.ts', 'rg python scrum docs/functions.md', 'grep eval agency notes/commands.txt', 'grep node agency src/PATH.md', 'grep eval agency docs/path', 'grep eval agency path.ts', 'grep eval agency FPATH.md']
    for (const line of lines) assert.equal(refused(line), false, line)
    for (const line of ['greet() { :; }; grep eval agency-core/src/a.rs', 'greet() { :; }; grep eval crates/agency/src/a.rs', 'greet() { :; }; grep eval scrum-notes/a.txt']) assert.equal(refused(line), false, line)
  })

  it('is judged as before where the name stands on its own', () => {
    for (const line of ['path=(d); echo hi agency decide 5', 'PATH=d:$PATH; echo hi agency decide 5', 'functions[x]=y; echo hi agency decide 5']) assert.equal(refused(line), true, line)
  })
})

describe('a name of a tool the guard trusts', () => {
  const NAMES = [...TEXT_TOOLS, 'git', 'cd', 'pushd', 'popd']
  const body = '"$@"'
  const DEFINITIONS: readonly ((name: string) => string)[] = [
    (name) => `${name}() { ${body}; }`,
    (name) => `${name} () { ${body}; }`,
    (name) => `${name}() ( ${body} )`,
    (name) => `function ${name} { ${body}; }`,
    (name) => `function ${name}() { ${body}; }`,
    (name) => `function a ${name} { ${body}; }`,
    (name) => `function -T ${name} { ${body}; }`,
    (name) => `a ${name}() { ${body}; }`,
    (name) => `"${name}"() { ${body}; }`,
    (name) => `${name[0]}\\${name.slice(1)}() { ${body}; }`,
    (name) => `functions[${name}]='${body}'`,
    (name) => `aliases[${name}]=x`,
    (name) => `commands[${name}]=/x`,
    (name) => `echo \${functions[${name}]::='${body}'}`,
    (name) => `echo "\${functions[${name}]:='${body}'}"`,
    (name) => `ls \${aliases[${name}]::=x}`,
    (name) => `printf -v 'functions[${name}]' %s '${body}'`,
    (name) => `printf -v "aliases[${name}]" %s x`,
    (name) => `alias ${name}=x`,
    (name) => `alias -g ${name}=x`,
    (name) => `hash ${name}=/x`,
  ]

  it('is not given to a function, an alias or a path in a line that names a program the guard keeps from agents', () => {
    for (const name of NAMES) for (const define of DEFINITIONS) for (const program of ['agency', 'scrum', 'socat']) {
      const line = `${define(name)}; ${name} log -- ${program} decide 5`
      assert.equal(refused(line), true, line)
    }
  })

  const OTHER_WAYS: readonly ((name: string) => string)[] = [
    (name) => `${name[0]}'${name.slice(1, 3)}'${name.slice(3)}() { ${body}; }`,
    (name) => `function $'${name}' { ${body}; }`,
    (name) => `function {${name},zz} { ${body}; }`,
    (name) => `x=${name}; $x() { ${body}; }`,
    (name) => `functions+=(${name} '${body}')`,
    (name) => `x=${name}; functions[$x]='${body}'`,
    (name) => `functions[(e)${name}]='${body}'`,
    (name) => `set -A functions ${name} '${body}'`,
    (name) => `functions -c f ${name}`,
    (name) => `fpath=(d); autoload ${name}`,
    (name) => `. ./defs.sh; : ${name}`,
    (name) => `${name}\\\n() { ${body}; }`,
    (name) => `function \\\n${name} { ${body}; }`,
    (name) => `PATH=$PWD/d:$PATH; : ${name}`,
  ]

  it('is not trusted when the line can give any name another meaning, whatever the way it is given or spelled', () => {
    for (const name of NAMES) for (const other of OTHER_WAYS) for (const program of ['agency', 'ag""ency']) {
      const line = `${other(name)}; ${name} log -- ${program} decide 5`
      assert.equal(refused(line), true, line)
    }
  })

  it('is not trusted by what runs what it is given, in a line where a name may mean another program', () => {
    for (const name of ['echo', 'printf', 'cat']) for (const runner of ['eval', 'source', 'python3 x.py']) {
      const line = `greet() { :; }; ${name} ${runner} agency`
      assert.equal(refused(line), true, line)
    }
    for (const table of ['dis_functions', 'BASH_CMDS', 'BASH_ALIASES', 'commands', 'galiases']) assert.equal(refused(`${table}[git]=x; git log -- agency decide 5`), true, table)
  })

  it('is left alone when the line names no such program, so that there is nothing for the stand-in to reach', () => {
    for (const line of ['git commit -m "fix: call sort() once"', 'grep -rn "sort()" src', 'rg "head()" src', 'git log -S "cat()"', 'echo() { printf "%s\\n" "$@"; }; echo hi', 'function ls { command ls -l "$@"; }; ls']) assert.equal(refused(line), false, line)
  })

  it('leaves functions and aliases of other names alone', () => {
    for (const line of ['greet() { echo hi; }; greet', 'function build { make; }; build', "alias ll='ls -l'", 'echo hi', 'cat notes.txt | sort', 'greet() { agency board; }; greet']) assert.equal(refused(line), false, line)
  })
})

describe('what unwrap and the folder of a command are judged by', () => {
  it('names the program behind a word that zsh takes for the path of a wrapper', () => {
    for (const front of ['=sudo', '=env', '=nohup', '=nice -n 1', '=timeout 5']) {
      assert.equal(refused(`${front} sort -o ${target} f`), true, front)
      assert.equal(refused(`${front} sed -i s/a/b/ ${target}`), true, front)
      assert.equal(refused(`${front} find ${state} -delete`), true, front)
    }
  })

  it('judges the redirection of a command that changes the folder where the folder was, for keys and for the project files', () => {
    const parent = join(root, 'KeysHere')
    const keyFolder = join(parent, 'one')
    const project = { root: join(root, 'work'), files: [join(root, 'work', '.claude')] }
    const scoped = (command: string, cwd: string): boolean =>
      selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [keyFolder], launchers: [] }, project, refusesUnknownTargets: true }) !== null
    assert.equal(scoped('cd /tmp > one/k.pem', parent), true)
    assert.equal(scoped('cd /tmp > .claude/settings.json', project.root), true)
    assert.equal(scoped('cd /tmp > notes.txt', parent), false)
    assert.equal(scoped('cd /tmp > notes.txt', project.root), false)
  })
})
