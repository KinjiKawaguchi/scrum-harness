import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { allCommands } from '../src/hooks/command-reach.ts'
import { optionOf } from '../src/hooks/compose-words.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A folder of its own, with the folder of the keys and the store beside the project: nothing outside it is read. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-input-'))
const KEYS = join(ROOT, 'agent-keys')
const FOLDER = join(ROOT, 'app')
const SETTINGS = join(ROOT, 'settings')
for (const folder of [KEYS, FOLDER, SETTINGS]) mkdirSync(folder)

const services = (folder: string): string => `services:\n  web:\n    image: i\n    volumes:\n      - ${folder}:/in\n`
const pod = (folder: string): string => `apiVersion: v1\nkind: Pod\nspec:\n  volumes:\n  - name: d\n    hostPath:\n      path: ${folder}\n`
const target = (folder: string): string => `target "web" {\n  context = "${folder}"\n}\n`
/** The files whose name starts with `keys` name the folder of the keys, and those that start with `fine` a folder of the project. */
for (const [name, text] of [['keys.yaml', services(KEYS)], ['fine.yaml', services('./data')], ['keys-pod.yaml', pod(KEYS)], ['fine-pod.yaml', pod('/var/data')], ['keys.hcl', target(KEYS)], ['fine.hcl', target('./data')]] as const) {
  writeFileSync(join(FOLDER, name), text)
  writeFileSync(join(SETTINGS, name), text)
}
writeFileSync(join(SETTINGS, '.env'), 'COMPOSE_FILE=-\n')
writeFileSync(join(SETTINGS, 'docker-bake.hcl'), target(KEYS))

const reasonOf = (command: string, cwd = FOLDER): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })
const isRefused = (command: string, cwd = FOLDER): boolean => reasonOf(command, cwd) !== null

/** Each program that reads such a file from its input, in every spelling of the option, with the files that it is given. */
const PROGRAMS: readonly (readonly [string, string, string])[] = [
  ...['docker compose -f - up', 'docker compose -f- up', 'docker compose -f=- up', 'docker compose --file=- up', 'docker compose --file - up', 'docker-compose -f- up', 'sudo docker compose -f - up', 'COMPOSE_FILE=- docker compose up', 'docker compose -f fine.yaml -f - up', 'docker compose -Dp q -f - up', 'docker compose -DH q -f - up', 'docker stack deploy -c - app', 'docker stack deploy -c- app', 'docker stack deploy -dc - app', 'docker stack deploy -dqc- app', 'docker stack deploy --compose-file=- app'].map((line) => [line, 'yaml', ''] as const),
  ...['docker buildx bake -f -', 'docker buildx bake -f-', 'docker buildx bake -Df -', 'docker buildx bake --file=-'].map((line) => [line, 'hcl', ''] as const),
  ...['podman kube play -', 'podman play kube -', 'podman kube play --replace -'].map((line) => [line, 'yaml', '-pod'] as const),
]

describe('a file of services or pods that a program reads from its input', () => {
  for (const [line, ending, kind] of PROGRAMS) {
    it(`is judged by what the named file holds: ${line}`, () => {
      assert.ok(isRefused(`${line} < keys${kind}.${ending}`))
      assert.equal(isRefused(`${line} < fine${kind}.${ending}`), false)
    })

    it(`is refused where the line does not show which file it is: ${line}`, () => {
      const fine = `fine${kind}.${ending}`
      const text = 'x: $(cat a)\n$TEXT\n'
      for (const input of [`< fin*${kind}.${ending}`, `< {fine,keys}${kind}.${ending}`, '< $FILE', '< "$FILE"', `< $(ls ${fine})`, `< <(cat ${fine})`, `< ${fine} < ${fine}`, `< ${fine} <<< "a: b"`, `< ${fine} <<E\na: b\nE`, `<&3 < ${fine}`, `< ${fine} 0<&3`, '<&3', '<<< "$TEXT"', '<<< "$(cat a)"', `<<E\n${text}E`]) {
        assert.ok(isRefused(`${line} ${input}`), input)
      }
      for (const input of [`cat a | ${line} < ${fine}`, `cat a |& ${line} < ${fine}`, `coproc ${line} < ${fine}`, `cat a | ${line} <<< "a: b"`, `cat a | ${line}`, `cat a | ${line} < ${fine}; ls; ls`]) assert.ok(isRefused(input), input)
    })
  }

  it('is judged where the settings of the folder say that it comes from the input', () => {
    assert.ok(isRefused('docker compose up < keys.yaml', SETTINGS))
    assert.ok(isRefused('docker compose up', SETTINGS))
    assert.equal(isRefused('docker compose up < fine.yaml', SETTINGS), false)
  })

  it('is the one that a variable of the line names', () => {
    assert.ok(isRefused('F=keys.yaml; docker compose -f - up < $F'))
    assert.ok(isRefused('F="fin*"; docker compose -f - up < $F.yaml'))
    assert.equal(isRefused('F=fine; docker compose -f - up < "$F.yaml"'), false)
  })

  it('is refused behind a program that runs another one, as it is without', () => {
    for (const line of ['sudo docker compose -f - up <&3 < fine.yaml', 'nice env A=b docker compose -f - up <<< "$TEXT"', 'timeout 5 docker compose -f - up < fin*.yaml', "sh -c 'docker compose -f - up < fin*.yaml'"]) assert.ok(isRefused(line), line)
    for (const line of ['nice env A=b docker compose -f - up < fine.yaml', 'timeout 5 docker compose -f - up < fine.yaml', "sh -c 'docker compose -f - up < fine.yaml'"]) assert.equal(isRefused(line), false, line)
  })

  it('is refused where it is given as the input of what stands around the program, and judged where the program itself is given it', () => {
    for (const [line, ending, kind] of PROGRAMS) {
      const fine = `fine${kind}.${ending}`
      for (const around of [`{ ${line}; } < ${fine}`, `if true; then ${line}; fi < ${fine}`, `while true; do ${line}; done < ${fine}`, `exec < ${fine}; ${line}`, `sh -c '${line}' < ${fine}`]) assert.ok(isRefused(around), around)
      for (const within of [`{ ${line} < ${fine}; }`, `(${line} < ${fine})`, `if true; then ${line} < ${fine}; fi`, `sh -c '${line} < ${fine}'`]) assert.equal(isRefused(within), false, within)
    }
  })

  it('is the input of the program behind the head of a loop or a condition in the short form of zsh', () => {
    for (const head of ['repeat 1', 'if [[ y ]]', 'for x (a)']) {
      for (const input of ['<<< "$TEXT"', '<&3 < fine.yaml', '< fin*.yaml', '< keys.yaml']) assert.ok(isRefused(`${head} docker compose -f - up ${input}`), `${head} ${input}`)
      for (const line of [`${head} docker compose -f - up < fine.yaml`, `cat a | wc; ${head} docker compose -f - up < fine.yaml`, `${head} docker compose -f - up <<< "a: b"`]) assert.equal(isRefused(line), false, line)
    }
  })

  it('is refused behind a pipe, whatever stands inside the command', () => {
    assert.ok(isRefused('cat a | docker compose -p "$(ls)" -f - up < fine.yaml'))
    assert.equal(isRefused('docker compose -p "$(ls | head -1)" -f - up < fine.yaml'), false)
  })

  describe('whose first line holds the path of a web address', () => {
    const probe = '{"httpGet":{"path":"/","port":80}}'
    const podOf = (volumes: string): string => `{"kind":"Pod","spec":{"containers":[{"name":"c","livenessProbe":${probe}}]${volumes}}}`
    const mounting = (folder: string): string => podOf(`,"volumes":[{"name":"d","hostPath":{"path":"${folder}"}}]`)
    const web = podOf('')
    const blockOf = (folder: string): string => ` httpGet:\n      path: /\n    hostPath:\n      path: ${folder}`
    for (const [name, text] of [['web.json', web], ['web-fine.json', mounting('/var/data')], ['web-keys.json', mounting(KEYS)], ['rest.yaml', ' httpGet:\n      path: /']] as const) writeFileSync(join(FOLDER, name), `${text}\n`)

    it('goes through on the input, as it does by its name', () => {
      for (const name of ['web.json', 'web-fine.json', 'rest.yaml']) {
        assert.equal(isRefused(`podman kube play ${name}`), false, name)
        assert.equal(isRefused(`podman kube play - < ${name}`), false, name)
      }
      assert.equal(isRefused(`podman kube play - <<'E'\n${web}\nE`), false)
    })

    it('is refused where the same text mounts a guarded folder', () => {
      for (const line of ['podman kube play web-keys.json', 'podman kube play - < web-keys.json', `podman kube play - <<'E'\n${mounting(KEYS)}\nE`, `podman kube play - <<< '${blockOf(KEYS)}'`, `F=web-keys.json; podman kube play - < "$F"`]) assert.ok(isRefused(line), line)
    })

    it('is refused where the line does not show the text', () => {
      const line = 'podman kube play -'
      for (const given of [`${line} < we*.json`, `${line} < "$Y"`, `${line} < "$(ls web.json)"`, `${line} <<< "$TEXT"`, `${line} <<E\n$TEXT\n${web}\nE`, `${line} <<E\n$(cat a)\n${web}\nE`, line]) assert.ok(isRefused(given), given)
      for (const given of [`F=web.json; ${line} < "$F"`, `${line} <<< '${blockOf('/var/data')}'`]) assert.equal(isRefused(given), false, given)
    })

    it('is refused where the shell may put another text in front of it', () => {
      for (const name of ['web.json', 'rest.yaml']) {
        for (const line of [`cat a | podman kube play - < ${name}`, `coproc podman kube play - < ${name}`, `podman kube play - <&3 < ${name}`, `podman kube play - < fine-pod.yaml < ${name}`, `podman kube play - < ${name} <<E\na: b\nE`]) assert.ok(isRefused(line), line)
      }
    })

    it('is refused where a part of the command that ends in a parenthesis stands between the two', () => {
      for (const name of ['web.json', 'rest.yaml']) {
        const line = `podman kube play - < ${name}`
        for (const part of ['x=(1)', 'x=(1 2)', 'x=()', 'x+=(1)', 'x[1]=(1)', 'x[1]=()', 'x=(1) y=(2)', 'y=2 x=(1) z=3', 'x=(\n1\n2\n)', 'x=($(ls | cat))', 'x=(1) sudo', 'x=a(b)', 'x=a(b)(c)', 'x=(1) y=a(b)', '> a(b)', 'x=(1) > a(b)', 'x="$(ls)"a(b)', ...['for', 'foreach', 'select', 'case'].flatMap((word) => [`env -u ${word} x=a(b)`, `x=(1) env -u ${word} y=a(b) z=c(d)`])]) {
          for (const given of [`cat a | ${part} ${line}`, `coproc ${part} ${line}`, `(cat a | ${part} ${line})`]) assert.ok(isRefused(given), given)
        }
        for (const given of ['<', '<<<', '<&']) assert.ok(isRefused(`${given}3 x=(1) ${line}`), given)
        assert.ok(isRefused(`<<E x=(1) ${line}\na: b\nE`))
      }
      assert.ok(isRefused('cat a | x=(1) docker compose -f - up < fine.yaml'))
      // The shell hands the pipe on to the command that its text spells.
      for (const line of ['podman kube play - < web.json', 'docker compose -f - up < fine.yaml']) assert.ok(isRefused(`cat a | sh -c '${line}'`), line)
    })

    it('goes through behind such a part where no input comes to it', () => {
      for (const name of ['web.json', 'rest.yaml']) {
        const line = `podman kube play - < ${name}`
        for (const front of ['x=(1 2)', 'x=a(b)', 'x=($(ls | cat))', 'x=(\n1\n2\n)', 'x=(1 2);', 'x=(1 2)\n', 'cat a; x=(1)', 'cat a | wc; x=(1)', 'cat a | x=(1);', 'cat a | x=(1)\n', 'cat a | ls b(c) &&', 'cat a | (ls);', 'coproc ls; x=(1)', 'coproc x=(1);', '(cat a | wc); x=(1)', 'x=(coproc)']) assert.equal(isRefused(`${front} ${line}`), false, front)
      }
    })

    it('goes through where the text in front stays outside', () => {
      for (const name of ['web.json', 'rest.yaml']) {
        for (const line of [`coproc { ls; podman kube play - < ${name}; }`, ...['for x (a) LINE', 'time for x (a) LINE', 'coproc for x (a) LINE', 'for x (a) for y (b) LINE', 'for x (a) env -u for y=a(b) LINE', 'foreach x (a) LINE; end', 'select x (a) LINE', 'case x in (a) LINE;; esac'].map((loop) => `cat a | ${loop.replace('LINE', () => `podman kube play - < ${name}`)}`)]) assert.equal(isRefused(line), false, line)
      }
    })
  })

  it('is a file as it is on the disk, whose dollar signs the shell leaves alone', () => {
    writeFileSync(join(FOLDER, 'probe.yaml'), 'kind: Pod\nspec:\n  containers:\n  - name: c\n    env:\n    - name: PRICE\n      value: 5$ a day\n    livenessProbe:\n      httpGet:\n        path: /\n        port: 80\n')
    for (const by of ['probe.yaml', '- < probe.yaml']) assert.equal(isRefused(`podman kube play ${by}`), false, by)
  })

  it('is refused where the named file is none that can be read', () => {
    for (const line of ['docker compose -f - up < /dev/stdin', 'podman kube play - < /dev/fd/3']) assert.match(reasonOf(line) ?? '', /cannot be read/, line)
  })

  it('is not taken from the value of another option, so that the file of the folder is judged', () => {
    for (const line of ['docker buildx bake', 'docker -cfirst buildx bake', 'docker -Hf buildx bake', 'docker -lf buildx bake']) assert.ok(isRefused(line, SETTINGS), line)
    assert.equal(isRefused('docker buildx bake -f fine.hcl', SETTINGS), false)
  })

  it('is refused in a coprocess, wherever that starts', () => {
    for (const line of ['coproc sudo docker compose -f - up < fine.yaml', 'if true; then coproc docker compose -f - up < fine.yaml; fi', 'coproc docker compose -f - up']) assert.match(reasonOf(line) ?? '', /by a pipe/, line)
    for (const line of ['coproc docker compose -f fine.yaml up', 'docker compose -p coproc -f - up < fine.yaml', 'coproc cat; docker compose -f - up < fine.yaml']) assert.equal(isRefused(line), false, line)
  })

  it('is named by the option that stands in one word with others or with its value', () => {
    for (const [before, after, ending] of [['docker stack deploy -c', ' app', 'yaml'], ['docker stack deploy -dc', ' app', 'yaml'], ['docker stack deploy -dqc ', ' app', 'yaml'], ['docker compose -f', ' up', 'yaml'], ['docker buildx bake -Df', '', 'hcl'], ['docker buildx bake -Df ', '', 'hcl'], ['docker -Dc other compose -f ', ' up', 'yaml'], ['docker -DH ssh://a buildx bake -f ', '', 'hcl'], ['docker -cother compose -f ', ' up', 'yaml'], ['docker compose -pf -f ', ' up', 'yaml'], ['docker compose -Hf -f ', ' up', 'yaml'], ['docker -Dcother kube play ', '', 'yaml']] as const) {
      assert.ok(isRefused(`${before}keys.${ending}${after}`), before)
      assert.equal(isRefused(`${before}fine.${ending}${after}`), false, before)
    }
  })

  it('is named behind an option that is not known, whose value may stand in the same word', () => {
    for (const before of ['nerdctl -ntool compose -f ', 'nerdctl -nc compose -f ', 'docker-compose -f', 'podman -rc x compose -f ']) {
      assert.ok(isRefused(`${before}keys.yaml up stack`), before)
      assert.equal(isRefused(`${before}fine.yaml up stack`), false, before)
    }
  })

  it('is found behind letters that share a word only where the last of them takes the next word', () => {
    // `-Dc x` names a context, and in `-Dv` and `-D` no letter takes a word.
    for (const before of ['docker -Dc x compose -f ', 'docker -Dv compose -f ', 'docker -D compose -f ', 'docker -Dc compose compose -f ']) {
      assert.ok(isRefused(`${before}keys.yaml up`), before)
      assert.equal(isRefused(`${before}fine.yaml up`), false, before)
    }
    // Here `compose` is the name of the context, so the line names no subcommand that reads a file.
    for (const line of ['docker -Dc compose -f keys.yaml up', 'docker -c compose -f keys.yaml up']) assert.equal(isRefused(line), false, line)
  })

  it('is refused with a reason that names the way out', () => {
    for (const line of ['podman kube play - < fin*.yaml', 'docker compose -f - up < $FILE', 'docker compose -f - up <&3 < fine.yaml', 'docker compose -f - up <<< "$TEXT"']) assert.match(reasonOf(line) ?? '', /does not show which one.*write the name of the file out/, line)
  })
})

describe('a text of services in the line', () => {
  it('is refused where the shell makes a whole line of it', () => {
    for (const made of ['$TEXT', '  ${TEXT}', '${A}${B}', '$A$B  ', '$1', '$@', '$*', '${TEXT:-a}', '${A:-${B}}', '$TEXT # note', '\'$A\' $B', '$(cat a)', '  $(cat a) # b', '`cat a`']) {
      assert.ok(isRefused(`docker compose -f - up <<E\nservices: {}\n${made}\nE`), made)
      assert.ok(isRefused(`docker compose -f - up <<< "${made}"`), made)
    }
  })

  it('is judged as it is written where only a part of a line is made', () => {
    for (const made of ['    image: $IMAGE', '    image: ${IMAGE}:$TAG', '  ${NAME}:', '    image: $(cat tag)', '    # made by $USER', '    command: a `date`', '    command: |\n      $RUN a # b']) assert.equal(isRefused(`docker compose -f - up <<E\nservices:\n  web:\n${made}\nE`), false, made)
    assert.ok(isRefused(`docker compose -f - up <<E\n${services(KEYS)}    image: $IMAGE\nE`))
    assert.equal(isRefused('docker compose -f - up <<< "services: {web: {image: $IMAGE}}"'), false)
  })
})

describe('a program that reads no file of services from its input', () => {
  it('may be given any input', () => {
    for (const line of ['docker compose -f fine.yaml up < $FILE', 'docker compose -f fine.yaml run -T web sh < fin*.txt', 'cat a | docker compose -f fine.yaml exec -T web sh', 'docker compose -f - ps < fin*.yaml', 'docker compose -f - down <&3', 'docker stack ps -f name=a app', 'cat a.txt < fin*.txt', 'docker build -f- . < Dockerfile']) assert.equal(isRefused(line), false, line)
  })

  it('is that of the program alone where a condition with a group in it stands in front, with a `;` between or without', () => {
    for (const between of ['', ';']) for (const head of ['if [[ ( -n a ) ]]BETWEEN then BODY; fi', 'while [[ ( -n a ) ]]BETWEEN do BODY; done', 'until [[ ! ( a ) ]]BETWEEN do { BODY }; done']) {
      const line = (file: string): string => head.replace('BETWEEN', between).replace('BODY', `docker compose -f - up < ${file}.yaml`)
      assert.ok(isRefused(line('keys')), line('keys'))
      assert.equal(isRefused(line('fine')), false, line('fine'))
    }
  })
  it('takes nothing from the pipe of another line', () => {
    for (const line of ['ls | wc -l; docker compose -f - up < fine.yaml', 'docker compose -f - up < fine.yaml | tail', 'ls | while read f; do docker compose -f - up < fine.yaml; done', 'docker compose -f - up < fine.yaml; ls | wc -l; ls']) assert.equal(isRefused(line), false, line)
  })
})

describe('an option of a container program', () => {
  it('is read with the value that stands in its word', () => {
    for (const [word, name, value] of [['--file=a=b', '--file', 'a=b'], ['--file=', '--file', ''], ['-f=a', '-f', 'a'], ['-fa=b', '-f', 'a=b'], ['-dfa', '-f', 'a'], ['-dqf-', '-f', '-'], ['-pfa', '-p', 'fa']] as const) assert.deepEqual(optionOf(word, 'fp'), { name, value }, word)
  })

  it('has the next word as its value, or none, where its word holds none', () => {
    for (const [word, name] of [['--file', '--file'], ['-f', '-f'], ['-df', '-f'], ['-d', '-d'], ['-', '-'], ['f', 'f'], ['a-f', 'a-f'], ['-d=fa', '-d=fa'], ['--no-f', '--no-f']] as const) assert.deepEqual(optionOf(word, 'fp'), { name, value: null }, word)
  })
})

describe('the input of a command as the line is read', () => {
  const inputOf = (line: string): unknown => {
    const { inputs, isInputText, isInputCopied } = allCommands(line)[0] ?? {}
    return { inputs, isInputText, isInputCopied }
  }

  it('tells a file from a text and from a copied descriptor', () => {
    assert.deepEqual(inputOf('cat < a'), { inputs: ['a'], isInputText: undefined, isInputCopied: undefined })
    assert.deepEqual(inputOf('cat <<< a'), { inputs: ['a'], isInputText: true, isInputCopied: undefined })
    for (const line of ['cat <&3', 'cat 0<&3']) assert.deepEqual(inputOf(line), { inputs: undefined, isInputText: undefined, isInputCopied: true }, line)
    assert.deepEqual(allCommands('repeat 1 cat <<< a').filter(({ inputs }) => inputs !== undefined).map(({ isInputText }) => isInputText), [true, true])
    assert.deepEqual(allCommands('repeat 1 cat <&3').filter(({ words }) => words.includes('cat')).map(({ isInputCopied }) => isInputCopied), [true, true])
    // An input in front of the words of a loop stays with the command that the loop runs.
    assert.deepEqual(allCommands('<<< a repeat 1 cat').filter(({ inputs }) => inputs !== undefined).map(({ isInputText }) => isInputText), [true, true])
    assert.deepEqual(allCommands('<&3 repeat 1 cat').filter(({ words }) => words.includes('cat')).map(({ isInputCopied }) => isInputCopied), [true, true])
    for (const line of ['cat 2<&1', 'cat 3<&-', 'cat 2>&1']) assert.deepEqual(inputOf(line), { inputs: undefined, isInputText: undefined, isInputCopied: undefined }, line)
  })

  it('is told of the command that has it alone', () => {
    const [, second] = allCommands('cat <<< a <&3; cat < b')
    assert.deepEqual([second?.inputs, second?.isInputText, second?.isInputCopied], [['b'], undefined, undefined])
  })
})
