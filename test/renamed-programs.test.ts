import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configPath } from '../src/config.ts'
import { isUnreadable, TEXT_TOOLS } from '../src/hooks/command-reach.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

const root = mkdtempSync(join(tmpdir(), 'rp-'))
const state = join(root, 'st')
const p = paths(state)
mkdirSync(dirname(p.shellPatterns), { recursive: true })
writeFileSync(p.shellPatterns, 'x\n')
const target = configPath(state)
const guard = (command: string, cwd = '/work/app'): boolean =>
  isUnreadable(command) || selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true }) !== null
const refused = (command: string, cwd?: string): boolean => guard(command, cwd)

describe('a redirection of a command that changes the working folder', () => {
  it('is opened where the folder was before, so it names the file there', () => {
    for (const mover of ['cd', 'pushd']) for (const operator of ['>', '>>', '2>', '&>']) {
      assert.equal(refused(`cd ${state}; ${mover} /work/app ${operator} config.json`), true, `${mover} ${operator}`)
      assert.equal(refused(`${mover} ${state} ${operator} config.json`), false, `${mover} ${operator} (the folder before is another)`)
    }
  })

  it('does not change what the commands after it are judged in', () => {
    assert.equal(refused(`cd ${state}; cd /work/app; echo x > config.json`), false)
    assert.equal(refused(`cd /work/app; cd ${state}; echo x > config.json`), true)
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
