import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { scanCompose } from '../src/hooks/compose-yaml.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A project folder of its own, the folder of the keys and the store beside it: nothing outside this folder is read. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-files-'))
const KEYS = join(ROOT, 'agent-keys')
const STORE = join(ROOT, 'scrum')
mkdirSync(KEYS)
let counter = 0
/** A new folder of the project, with the files that are given in it. */
function project(files: Readonly<Record<string, string>>): string {
  counter += 1
  const folder = join(ROOT, `app-${counter}`)
  mkdirSync(folder)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  return folder
}
const isRefusedIn = (cwd: string, command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null

/** Every way for a file of services to name a path of this machine. */
const FORMS = (path: string): readonly string[] => [
  `services:\n  web:\n    image: i\n    volumes:\n      - ${path}:/in\n`,
  `services:\n  web:\n    volumes:\n      - "${path}:/in:ro"\n`,
  `services:\n  web:\n    volumes:\n    - ${path}:/in\n`,
  `services:\n  web:\n    volumes: [${path}:/in, other:/o]\n`,
  `services:\n  web:\n    volumes:\n      - type: bind\n        source: ${path}\n        target: /in\n`,
  `services:\n  web:\n    volumes:\n      - source: "${path}"\n        type: bind\n        target: /in\n`,
  `services:\n  web:\n    build: ${path}\n`,
  `services:\n  web:\n    build:\n      context: ${path}\n      dockerfile: Dockerfile\n`,
  `services:\n  web:\n    build:\n      additional_contexts:\n        more: ${path}\n`,
  `services:\n  web:\n    env_file: ${path}\n`,
  `services:\n  web:\n    env_file:\n      - .env\n      - ${path}\n`,
  `services:\n  web:\n    env_file:\n      - path: ${path}\n        required: false\n`,
  `services:\n  web:\n    secrets:\n      - k\nsecrets:\n  k:\n    file: ${path}\n`,
  `configs:\n  c:\n    file: ${path}\n`,
  `volumes:\n  data:\n    driver_opts:\n      type: none\n      o: bind\n      device: ${path}\n`,
]
/** A file of services that names the folder of the keys from a folder beside it, so that the line itself does not spell the path. */
const RELATIVE = 'services:\n  web:\n    volumes:\n      - ../agent-keys:/in\n'
const COMMANDS = ['docker compose up', 'docker compose up -d web', 'docker-compose up', 'docker compose run web ls', 'docker compose build', 'sudo docker compose up', 'env A=1 docker compose up', 'podman compose up', 'docker -H h compose up', 'docker compose --profile p up']
const HOLDERS = [KEYS, join(KEYS, 'one.key'), ROOT, join(ROOT, '..')]

describe('a mount that a file of services names', () => {
  it('is judged as the path that a mount of the line is, whatever form the file gives it', () => {
    for (const holder of HOLDERS) for (const [at, text] of FORMS(holder).entries()) {
      const folder = project({ 'compose.yaml': text })
      assert.ok(isRefusedIn(folder, 'docker compose up'), `form ${at}: ${holder}`)
    }
  })
  it('is judged for every way to run the program', () => {
    const folder = project({ 'compose.yaml': FORMS(KEYS)[0] as string })
    for (const command of COMMANDS) assert.ok(isRefusedIn(folder, command), command)
  })
  it('is let through where it names a path of the project, a volume or nothing', () => {
    for (const path of ['./data', '.', '/work/other', './out/a b']) for (const text of FORMS(path)) assert.equal(isRefusedIn(project({ 'compose.yaml': text }), 'docker compose up'), false, `${path}\n${text}`)
    const plain = 'services:\n  web:\n    image: i\n    ports:\n      - "80:80"\n    volumes:\n      - data:/in\n      - /in\n    environment:\n      - A=b\n    secrets:\n      - source: k\n'
    assert.equal(isRefusedIn(project({ 'compose.yaml': plain }), 'docker compose up'), false)
  })
  it('is read from the folder of the file, and not from the folder of the line', () => {
    const folder = project({ 'compose.yaml': `services:\n  web:\n    volumes:\n      - ../agent-keys:/in\n` })
    assert.ok(isRefusedIn(folder, 'docker compose up'))
    assert.ok(isRefusedIn(join(folder, '..'), `docker compose -f ${join(folder, 'compose.yaml')} up`))
    for (const line of ['docker compose version', 'docker compose ps', 'docker compose logs web', 'docker compose down']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('is judged where a path is told by a variable, as the guard judges it for a mount of the line', () => {
    for (const path of ['${DIR}/a', '$DIR', '${DIR:-./a}']) assert.equal(isRefusedIn(project({ 'compose.yaml': `services:\n  web:\n    volumes:\n      - ${path}:/in\n` }), 'docker compose up'), false, path)
    // The home folder is the folder that holds the guarded files, so the result does not depend on the machine the test runs on.
    const realHome = process.env.HOME
    try {
      process.env.HOME = ROOT
      assert.ok(isRefusedIn(project({ 'compose.yaml': 'services:\n  web:\n    volumes:\n      - ${HOME}:/in\n' }), 'docker compose up'))
    } finally {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
    }
  })
})

describe('the file of services that a command reads', () => {
  const holds = (name: string): Readonly<Record<string, string>> => ({ [name]: FORMS(KEYS)[0] as string })
  it('is the one that the program looks for in the folder, and in the folders above it', () => {
    for (const name of ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml']) assert.ok(isRefusedIn(project(holds(name)), 'docker compose up'), name)
    const above = project({ 'compose.yaml': FORMS(KEYS)[0] as string, 'sub/x': '' })
    assert.ok(isRefusedIn(join(above, 'sub'), 'docker compose up'))
    assert.ok(isRefusedIn(project({ 'compose.override.yaml': FORMS(KEYS)[0] as string, 'compose.yaml': 'services: {}\n' }), 'docker compose up'))
  })
  it('is the one that an option names, or several', () => {
    const folder = project({ 'x.yaml': FORMS(KEYS)[0] as string, 'compose.yaml': 'services: {}\n', 'y.yaml': 'services: {}\n' })
    for (const option of ['-f x.yaml', '--file x.yaml', '--file=x.yaml', '-fx.yaml', '-f y.yaml -f x.yaml', `-f ${join(folder, 'x.yaml')}`]) assert.ok(isRefusedIn(folder, `docker compose ${option} up`), option)
    assert.equal(isRefusedIn(folder, 'docker compose -f y.yaml up'), false)
  })
  it('is the one that the variable of the line names, or the file of settings of the folder', () => {
    const folder = project({ 'x.yaml': FORMS(KEYS)[0] as string, 'y.yaml': 'services: {}\n', 'compose.yaml': 'services: {}\n' })
    for (const line of ['COMPOSE_FILE=x.yaml docker compose up', 'COMPOSE_FILE=y.yaml:x.yaml docker compose up', 'export COMPOSE_FILE=x.yaml; docker compose up', 'COMPOSE_FILE="x.yaml" docker-compose up']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'COMPOSE_FILE=y.yaml docker compose up'), false)
    assert.ok(isRefusedIn(project({ 'x.yaml': FORMS(KEYS)[0] as string, '.env': 'A=b\nCOMPOSE_FILE=x.yaml\n' }), 'docker compose up'))
    assert.equal(isRefusedIn(project({ 'x.yaml': FORMS(KEYS)[0] as string, '.env': 'A=b\n' }), 'docker compose up'), false)
  })
  it('is the one that a stack deploy names, and an option after the subcommand is none of the files', () => {
    const folder = project({ 'x.yaml': FORMS(KEYS)[0] as string, 'Dockerfile': 'FROM i\n', 'compose.yaml': 'services: {}\n' })
    for (const line of ['docker stack deploy -c x.yaml app', 'docker stack deploy --compose-file=x.yaml app']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'docker compose build -f x.yaml'), false)
    assert.equal(isRefusedIn(folder, 'docker compose build -f Dockerfile .'), false)
  })
  it('is read relative to the project folder that an option gives', () => {
    const folder = project({ 'sub/compose.yaml': 'services:\n  web:\n    volumes:\n      - ../../agent-keys:/in\n' })
    assert.ok(isRefusedIn(folder, 'docker compose --project-directory sub up') || isRefusedIn(folder, `docker compose -f ${join(folder, 'sub', 'compose.yaml')} up`))
    assert.ok(isRefusedIn(folder, 'docker compose -f sub/compose.yaml up'))
  })
  it('is the folder that a cd of the line leads to', () => {
    const folder = project({ 'sub/compose.yaml': FORMS(KEYS)[0] as string })
    for (const line of ['cd sub && docker compose up', 'cd sub; docker compose up', `cd ${join(folder, 'sub')} && docker compose up`, 'cd sub && ls && docker compose up']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'cd . && docker compose version'), false)
  })
  it('is read from the text that the line gives it on its input', () => {
    const folder = project({ 'in.yaml': FORMS(KEYS)[0] as string, 'ok.yaml': 'services: {}\n' })
    for (const line of [`docker compose -f - up < in.yaml`, `docker compose -f - up <<EOF\n${RELATIVE}EOF`, `docker compose --file=- up <<'EOF'\n${RELATIVE}EOF`]) assert.ok(isRefusedIn(folder, line), line)
    for (const line of ['docker compose -f - up < ok.yaml', `docker compose -f - up <<EOF\n${FORMS('./a')[0]}EOF`, 'docker compose -f - config < missing.yaml']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('is read from a here-string', () => {
    const folder = project({})
    assert.ok(isRefusedIn(folder, `docker compose -f - up <<< "${RELATIVE}"`))
    assert.equal(isRefusedIn(folder, 'docker compose -f - up <<< "services: {}"'), false)
  })
  it('is refused where it comes by a pipe, which the line does not show', () => {
    const folder = project({ 'ok.yaml': 'services: {}\n' })
    for (const line of ['docker compose -f - up', 'cat ok.yaml | docker compose -f - up', 'curl -s x | docker compose -f - up', 'echo "services: {}" | docker compose --file=- up']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'cat ok.yaml | docker compose up'), false)
  })
})

describe('a file of services that points to others', () => {
  const holding = FORMS(KEYS)[0] as string
  it('is followed through include, extends and the files of an option', () => {
    const cases: Readonly<Record<string, string>>[] = [
      { 'compose.yaml': 'include:\n  - other.yaml\n', 'other.yaml': holding },
      { 'compose.yaml': 'include:\n  - path: other.yaml\n', 'other.yaml': holding },
      { 'compose.yaml': 'include:\n  - path:\n      - other.yaml\n', 'other.yaml': holding },
      { 'compose.yaml': 'services:\n  web:\n    extends:\n      file: other.yaml\n      service: s\n', 'other.yaml': holding },
      { 'compose.yaml': 'include: [other.yaml]\n', 'other.yaml': holding },
      { 'compose.yaml': 'include:\n  - sub/a.yaml\n', 'sub/a.yaml': 'include:\n  - b.yaml\n', 'sub/b.yaml': holding },
    ]
    for (const files of cases) assert.ok(isRefusedIn(project(files), 'docker compose up'), JSON.stringify(Object.keys(files)))
  })
  it('reads the paths of an included file from the folder of that file', () => {
    const folder = project({ 'compose.yaml': 'include:\n  - sub/a.yaml\n', 'sub/a.yaml': 'services:\n  web:\n    volumes:\n      - ../../agent-keys:/in\n' })
    assert.ok(isRefusedIn(folder, 'docker compose up'))
    const other = project({ 'compose.yaml': 'include:\n  - sub/a.yaml\n', 'sub/a.yaml': 'services:\n  web:\n    volumes:\n      - ../data:/in\n' })
    assert.equal(isRefusedIn(other, 'docker compose up'), false)
  })
  it('is let through where the file that it points to is not there', () => {
    assert.equal(isRefusedIn(project({ 'compose.yaml': 'include:\n  - gone.yaml\nservices:\n  w:\n    image: i\n' }), 'docker compose up'), false)
    assert.equal(isRefusedIn(project({ 'compose.yaml': 'services: {}\n' }), 'docker compose -f gone.yaml up'), false)
  })
  it('is refused where the chain is too deep, too wide, or cannot be read', () => {
    const chain: Record<string, string> = { 'compose.yaml': 'include:\n  - f1.yaml\n' }
    for (let at = 1; at <= 8; at += 1) chain[`f${at}.yaml`] = `include:\n  - f${at + 1}.yaml\n`
    assert.ok(isRefusedIn(project(chain), 'docker compose up'))
    const wide: Record<string, string> = { 'compose.yaml': `include:\n${Array.from({ length: 40 }, (_, at) => `  - w${at}.yaml\n`).join('')}` }
    for (let at = 0; at < 40; at += 1) wide[`w${at}.yaml`] = 'services: {}\n'
    assert.ok(isRefusedIn(project(wide), 'docker compose up'))
    assert.ok(isRefusedIn(project({ 'compose.yaml': `services:\n  web:\n    environment:\n      - A=${'x'.repeat(300 * 1024)}\n` }), 'docker compose up'))
    assert.equal(isRefusedIn(project({ 'compose.yaml': 'include:\n  - f1.yaml\n', 'f1.yaml': 'include:\n  - f2.yaml\n', 'f2.yaml': 'services: {}\n' }), 'docker compose up'), false)
  })
  it('is refused where it cannot be read for another reason than that it is not there', { skip: process.getuid?.() === 0 }, () => {
    const folder = project({ 'compose.yaml': 'services: {}\n' })
    chmodSync(join(folder, 'compose.yaml'), 0)
    assert.ok(isRefusedIn(folder, 'docker compose up'))
  })
})

describe('a line that writes the file of services that it then reads', () => {
  const folder = project({ 'compose.yaml': 'services: {}\n', 'x.yaml': 'services: {}\n' })
  it('is refused, whatever writes the file', () => {
    for (const line of [
      'echo a > compose.yaml && docker compose up', 'cat x.yaml > compose.yml; docker compose up', 'tee compose.yaml < x.yaml; docker compose up', "sed -i 's/a/b/' compose.yaml && docker compose up", 'cp x.yaml docker-compose.yml && docker compose up',
      'echo a >> x.yaml; docker compose -f x.yaml up', 'cp .env.example .env.local; echo COMPOSE_FILE=x.yaml > .env && docker compose up', 'curl -s h | tee .env; docker compose up', 'dd if=x.yaml of=compose.yaml; docker compose up', 'cd sub && echo a > compose.yaml && docker compose up', 'mv x.yaml compose.yaml; docker-compose up',
      "cat > compose.yaml <<EOF\nservices: {}\nEOF\ndocker compose up",
    ]) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is let through where the line only reads the file, or writes another one', () => {
    for (const line of ['cat compose.yaml; docker compose up', 'grep image compose.yaml && docker compose up', 'echo a > out.txt && docker compose up', 'echo A=b > .env && docker compose up', "echo 'A=b' >> .env; docker compose up -d", "printf 'A=b\\n' > .env && docker compose up", 'touch .env; docker compose up', "sed -i 's/a/b/' .env && docker compose up", 'cp .env.example .env && docker compose up', 'cp compose.yaml /work/out/c.yaml; docker compose up', 'docker compose up > log.txt', 'docker compose config > out.yaml']) assert.equal(isRefusedIn(folder, line), false, line)
  })
})

describe('the scan of a file of services', () => {
  it('gives the pieces that may be paths and the files that it names, wherever and however they are written', () => {
    const text = [
      'name: x # a comment', 'include:', '  - a.yaml', '  - path: b.yaml', 'services:', '  web:', '    image: i:1', '    volumes:', '      - ./one:/in', '      - two:/named', '      - "${DIR:-./three}:/in:ro"', '      - /four:/f',
      '    env_file: five.env', '    build: ./six', 'secrets:', '  k:', '    file: ./eight',
    ].join('\n')
    const scanned = scanCompose(text)
    for (const path of ['./one', './three', '/four', './six', './eight']) assert.ok(scanned.paths.includes(path), path)
    assert.ok(scanned.paths.includes('five.env'))
    assert.deepEqual([...scanned.files].sort(), ['a.yaml', 'b.yaml'])
    assert.equal(scanned.paths.includes('two'), false)
    assert.equal(scanned.paths.includes('/'), false)
  })
  it('gives the same pieces for each way to write a list, a map, a quote, an anchor and a line break', () => {
    const P = '/made-up/keys'
    const forms = [
      `volumes: [{type: bind, source: ${P}, target: /in}]`, `{"services": {"web": {"volumes": ["${P}:/in"]}}}`, `web: {image: i, volumes: ["${P}:/in"]}`, `- &x ${P}:/in`, `source: &x ${P}`, `- !!str ${P}:/in`,
      `source: >-\n  ${P}`, `source:\n    ${P}`, `"source": '${P}'`, 'source: "\\x2f\\x6dade-up/keys"', `a:\rb: ${P}:/in\r`, `type=local,src=${P}`, `${P}`,
    ]
    for (const text of forms) assert.ok(scanCompose(text).paths.includes(P), JSON.stringify(text))
  })
  it('counts a word without a mark of a path where a key says that it is one, and a lone slash only on the side of the host', () => {
    assert.deepEqual(scanCompose('type: bind\nsource: agent-keys\n').paths, ['agent-keys'])
    assert.ok(scanCompose('volumes:\n  - data:/in\n  - /:/host\n').paths.includes('/'))
    assert.equal(scanCompose('volumes:\n  - data:/in\n  - /\n').paths.includes('/'), false)
    assert.equal(scanCompose('command: ["sh", "/"]\n').paths.includes('/'), false)
  })
  it('puts in the value of a variable that the environment gives, or the default', () => {
    const env = new Map([['D', '/made-up/keys'], ['E', '.']])
    for (const text of ['volumes:\n  - ${D}:/in', 'volumes:\n  - $D:/in', 'volumes:\n  - ${U:-/made-up/keys}:/in', 'volumes:\n  - ${E}/../..:/in']) assert.ok(scanCompose(text, env).paths.some((path) => path === '/made-up/keys' || path === './../..'), text)
    assert.ok(scanCompose('volumes:\n  - ${U}:/in').paths.includes('$U'))
  })
  it('gives nothing for text that is no file of services', () => {
    for (const text of ['', '---\n', '{}', 'just text', '- a\n- b\n', 'a: [\n', '\u0000\u0001', '...\n']) assert.deepEqual(scanCompose(text), { paths: [], files: [], softFiles: [], isTooMany: false }, JSON.stringify(text))
  })
  it('stops at the most paths it judges', () => {
    assert.equal(scanCompose(Array.from({ length: 5000 }, (_, at) => `./p${at}`).join('\n')).isTooMany, true)
  })
})

describe('what the program reads that the line does not spell out', () => {
  const keys = FORMS(KEYS)[0] as string
  it('is the file that an option names behind the options that take a value', () => {
    const folder = project({ 'evil.yaml': keys, 'compose.yaml': 'services: {}\n' })
    for (const line of ['docker compose -p up -f evil.yaml up', 'docker compose --profile build -f evil.yaml up', 'docker compose -f=evil.yaml up', 'docker compose --project-name up --file evil.yaml config']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is refused where the file is no plain file or its name is not in the line', () => {
    const folder = project({ 'evil.yaml': 'services: {}\n' })
    for (const line of ['docker compose -f /dev/stdin up < evil.yaml', 'docker compose -f /dev/fd/0 up', 'docker compose -f <(cat evil.yaml) up', 'docker compose -f evil.y* up', 'docker compose -f $X up', 'ls | xargs -I{} docker compose -f {} up', 'docker compose -f "$(ls)" up']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'X=evil.yaml; docker compose -f $X up'), false)
  })
  it('is read in the folder that the program is started in, or that the line leads to', () => {
    const folder = project({ 'sub/compose.yaml': keys })
    for (const line of ['env -C sub docker compose up', 'command cd sub; docker compose up', 'builtin cd sub; docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is refused where the folder that the line runs it in is not one that the guard can tell', () => {
    const folder = project({ 'compose.yaml': 'services: {}\n', 'sub/x': '' })
    for (const line of ['cd su* && docker compose up', 'D=sub; cd $D; docker compose up', 'cd "$(ls)" && docker compose up', 'cd $(pwd)/sub && docker compose up']) assert.ok(isRefusedIn(folder, line), line)
    for (const line of ['cd sub && docker compose up', 'cd sub; cd .. ; docker compose up', 'docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('is the file that the settings of the line, the folder or an option give, with the variables put in', () => {
    const folder = project({ 'x.yaml': keys, 'e.env': 'COMPOSE_FILE=x.yaml\n', 'm.yaml': 'services:\n  w:\n    volumes:\n      - ${D}:/in\n', 'd.env': `D=${KEYS}\n`, 'sep.env': 'COMPOSE_PATH_SEPARATOR=,\nCOMPOSE_FILE=c.yaml,x.yaml\n', 'c.yaml': 'services: {}\n' })
    for (const line of ['docker compose --env-file e.env up', 'docker compose --env-file sep.env up', `D=${KEYS} docker compose -f m.yaml up`, 'docker compose --env-file d.env -f m.yaml up']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'D=./a docker compose -f m.yaml up'), false)
  })
})

describe('what is not held against a line', () => {
  it('lets a copy of a folder through where it does not go to a folder that the files are read in', () => {
    const folder = project({ 'compose.yaml': 'services: {}\n', 'dist/a': '', 'out/b': '' })
    for (const line of ['cp -r dist out && docker compose up -d', 'cp -r dist fresh && docker compose up -d', 'cp -r dist . && docker compose up -d', 'cp -r dist ./ && docker compose up', 'rsync -a dist/ out/ && docker compose up', 'cp x.yaml out/compose.yaml && docker compose up', 'mv dist out; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
    for (const line of ['cp dist/compose.yaml . && docker compose up', 'cp x.yaml compose.yaml && docker compose up', 'cp -r dist "$D" && docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('reads a file that is only mounted when it can be, and holds it against no line when it cannot be', () => {
    const big = project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ./data.yaml:/d\n      - ./dir.yml:/e\n', 'data.yaml': `a: ${'x'.repeat(300 * 1024)}\n`, 'dir.yml/x': '' })
    assert.equal(isRefusedIn(big, 'docker compose up'), false)
    const holds = project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ./data.yaml:/d\n', 'data.yaml': RELATIVE })
    assert.ok(isRefusedIn(holds, 'docker compose up'))
  })
  it('refuses an included file that is too large or is a folder, and an extended one', () => {
    const cases: Readonly<Record<string, string>>[] = [{ 'compose.yaml': 'include:\n  - big.yaml\n', 'big.yaml': `a: ${'x'.repeat(300 * 1024)}\n` }, { 'compose.yaml': 'include:\n  - dir.yml\n', 'dir.yml/x': '' }, { 'compose.yaml': 'services:\n  w:\n    extends:\n      file: big.yaml\n      service: s\n', 'big.yaml': `a: ${'x'.repeat(300 * 1024)}\n` }]
    for (const files of cases) assert.ok(isRefusedIn(project(files), 'docker compose up'), JSON.stringify(Object.keys(files)))
  })
  it('puts in the defaults of variables that stand in one another', () => {
    assert.ok(isRefusedIn(project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ${A:-${B:-../agent-keys}}:/in\n' }), 'docker compose up'))
    assert.equal(isRefusedIn(project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ${A:-${B:-./data}}:/in\n' }), 'docker compose up'), false)
  })
})

describe('the settings and the variables that put a path in', () => {
  const folder = project({
    'm.yaml': 'services:\n  w:\n    volumes:\n      - ${D}:/in\n', 'x.yaml': RELATIVE, 'ok.yaml': 'services: {}\n',
    'a.env': 'D: ../agent-keys\n', 'b.env': 'B=../agent\nD=${B}-keys\n', 'c.env': 'COMPOSE_FILE=x.yaml\n', 'sub/compose.yaml': RELATIVE.replace('../', '../../'),
  })
  it('puts in a variable from the file of settings that is written with a colon or names an earlier one', () => {
    for (const line of ['docker compose --env-file a.env -f m.yaml up', 'docker compose --env-file b.env -f m.yaml up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('puts in the text of a variable that is set to a value that is there, and nothing where it is not', () => {
    const text = (path: string): string => `services:\n  w:\n    volumes:\n      - ${path}:/in\n`
    assert.ok(isRefusedIn(project({ 'compose.yaml': text('${NOBODY_SETS:+../agent-keys}') }), 'NOBODY_SETS=x docker compose up'))
    assert.equal(isRefusedIn(project({ 'compose.yaml': text('${NOBODY_SETS:+../agent-keys}') }), 'docker compose up'), false)
  })
  it('undoes every escape of a quoted string before it puts the variables in', () => {
    for (const quoted of ['"\\U0000002e\\U0000002e/agent-keys"', '"\\x2e\\x2e/agent-keys"', '"\\u002e\\u002e/agent-keys"', '"../agent-\\\nkeys"']) {
      assert.ok(isRefusedIn(project({ 'compose.yaml': `services:\n  w:\n    volumes:\n      - ${quoted}:/in\n` }), 'docker compose up'), quoted)
    }
    assert.ok(isRefusedIn(project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - "\\x24{D}:/in"\n' }), 'D=../agent-keys docker compose up'))
  })
  it('is read behind the older name of the option, the variable of the line for the files of settings, and the options of the program in front of the subcommand', () => {
    for (const line of ['docker compose --workdir sub up', 'COMPOSE_ENV_FILES=c.env docker compose up', 'docker --config compose compose -f x.yaml up', 'docker -H h compose -f x.yaml up', 'docker compose -f x.yaml scale w=2']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is refused where the folder or the file of settings is not spelled out', () => {
    for (const line of ['docker compose --project-directory su* up', 'docker compose --env-file e.* up', 'docker compose --workdir "$D" up', 'COMPOSE_ENV_FILES=e.* docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('takes the variable of the line from every way to set it', () => {
    for (const line of ['declare -x COMPOSE_FILE=x.yaml; docker compose up', 'typeset -x COMPOSE_FILE=x.yaml; docker compose up', 'readonly COMPOSE_FILE=x.yaml; docker compose up', 'export -- COMPOSE_FILE=x.yaml; docker compose up', 'env -i COMPOSE_FILE=x.yaml docker compose up', 'env -u A COMPOSE_FILE=x.yaml docker compose up']) assert.ok(isRefusedIn(folder, line), line)
    assert.equal(isRefusedIn(folder, 'COMPOSE_FILE=ok.yaml docker compose up'), false)
  })
})

describe('a line that makes what the command reads', () => {
  const folder = project({ 'compose.yaml': 'services: {}\n', 'sub/compose.yaml': 'services: {}\n', 'a.tar': '', 'e.env': 'A=b\n' })
  it('is refused where it unpacks, changes the tree, makes the folder it goes to, or builds the name of the file', () => {
    for (const line of [
      'tar xf a.tar && docker compose up', 'unzip a.zip; docker compose up', 'git apply x.patch && docker compose up -d', 'git am < x.patch && docker compose up', 'git clone u d; docker compose up', 'patch -p1 < x.patch && docker compose up',
      'mv sub n2; cd n2; docker compose up', 'cp -R sub n3; cd n3; docker compose up', 'mkdir out && cd out && docker compose up',
      'read -r COMPOSE_FILE; docker compose up', 'printf -v COMPOSE_FILE x.yaml; docker compose up', ': ${COMPOSE_FILE:=x.yaml}; docker compose up', "printf 'COMPOSE_%s=x.yaml' FILE > e2; docker compose up",
      'set -a; . ./e.env; docker compose up', 'source e.env && docker compose up', 'eval "$X"; docker compose up',
      `python3 -c "open('compose.yaml','w').write('x')"; docker compose up`, 'node -e "require(\'fs\').writeFileSync(\'.env\',\'x\')"; docker compose up',
    ]) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is let through for the lines that only run programs, read, or name a variable of the program', () => {
    for (const line of ['ls && docker compose up', 'git status && docker compose up', 'git pull && docker compose up -d', 'git checkout main && docker compose up', 'git switch b; git merge c; git rebase d; git stash; git reset --hard; git restore .; git fetch; docker compose up', 'git log --oneline | head; docker compose up', 'cd sub && ls && docker compose up', 'COMPOSE_PROJECT_NAME=x docker compose up', 'export COMPOSE_PROFILES=a; docker compose up', 'python3 build.py && docker compose up', 'mkdir -p out && docker compose up', 'tar tf a.tar; docker compose version']) assert.equal(isRefusedIn(folder, line), false, line)
  })
})

describe('what a line may name without making anything', () => {
  const folder = project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ./rules.yaml:/r\n', 'rules.yaml': `rules: [${Array.from({ length: 6000 }, (_, at) => `./r${at}`).join(', ')}]\n`, 'dist/app.js': '', 'dist2/compose.yaml': 'services: {}\n', '.git/HEAD': '', 'sub/x': '', '.env': 'A=b\n' })
  it('lets through a line that only names the word, or unpacks nothing', () => {
    for (const line of ['git commit -m "clone" && docker compose up', 'grep COMPOSE_PROJECT .env; docker compose up', 'unset COMPOSE_FILE; docker compose up', 'echo COMPOSE_FILE is set; docker compose up', 'tar -czf out.tgz sub && docker compose up', 'tar -tf a.tar; docker compose up', 'tar cf a.tar sub; docker compose up', 'unzip -l a.zip; docker compose up', 'git -C sub log; docker compose up', 'gunzip -c a.txt.gz | head; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('refuses a line that takes files out of an archive or a compressed file of services', () => {
    for (const line of ['tar -xzf a.tgz && docker compose up', 'tar xzf a.tgz && docker compose up', 'tar --extract -f a.tar; docker compose up', 'gunzip compose.yaml.gz && docker compose up', 'git -C sub clone u; docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('does not hold a file that is only mounted against the line, however large it is or whatever the line does to it', () => {
    for (const line of ['docker compose up', "sed -i 's/a/b/' rules.yaml && docker compose up", 'cp x.yaml rules.yaml && docker compose up', 'echo a > rules.yaml; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('lets a folder be copied in where it holds no file that is read, and refuses it where it does', () => {
    assert.equal(isRefusedIn(folder, 'cp -r dist . && docker compose up'), false)
    assert.ok(isRefusedIn(folder, 'cp -r dist2 . && docker compose up'))
  })
  it('reads the file of settings that the line reads into the shell, and goes to the top of the working tree', () => {
    for (const line of ['source .env && docker compose up', '. ./.env && docker compose up', 'set -a; source .env; set +a; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
    for (const line of ['cd "$(git rev-parse --show-toplevel)" && docker compose up', 'cd sub && cd "$(git rev-parse --show-toplevel)" && docker compose up']) assert.equal(isRefusedIn(join(folder, 'sub'), line), false, line)
    const keyed = project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ${D}:/in\n', '.env': 'D=../agent-keys\n', '.git/HEAD': '', 'sub/x': '' })
    assert.ok(isRefusedIn(keyed, 'source .env && docker compose up'))
    assert.ok(isRefusedIn(join(keyed, 'sub'), 'cd "$(git rev-parse --show-toplevel)" && docker compose up'))
    const running = project({ 'compose.yaml': 'services: {}\n', '.env': 'A=$(cd /)\n' })
    assert.ok(isRefusedIn(running, 'source .env && docker compose up'))
    assert.ok(isRefusedIn(project({ 'compose.yaml': 'services: {}\n', 'sub/x': '' }), 'cd "$(git rev-parse --show-toplevel)" && docker compose up'))
    assert.ok(isRefusedIn(folder, 'source ../other.env && docker compose up'))
  })
})

describe('a line that reads the file of settings into the shell', () => {
  const NAME = 'config' + '.json'
  const SAFE = 'services:\n  w:\n    image: x\n'
  const folder = project({ 'compose.yaml': SAFE, '.env': 'A=b\n', 'go.sh': 'cd /\n', 'd/compose.yaml': SAFE, 'd/x': '', 'dist/a.js': '', 'a.sql': '' })
  const withD = project({ 'compose.yaml': SAFE, '.env': `D=${KEYS}\n` })
  it('lets the ordinary forms through', () => {
    for (const line of ['source .env && npm test', 'set -a; source .env; set +a; docker compose up -d', 'export X=1; source .env; docker compose up', 'echo hi; source .env; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('is refused where a command in front of it can change the file or the folder', () => {
    for (const line of [`echo A=1 > .env; source .env; echo a > ${NAME}`, `cp go.sh .env; source .env; echo a > ${NAME}`, `printf 'A=1' >> .env && . ./.env && echo a > ${NAME}`, `echo hi > /dev/null; source .env; echo a > ${NAME}`, `f() { :; }; source .env; echo a > ${NAME}`]) assert.ok(isRefusedIn(folder, line), line)
    const large = project({ 'compose.yaml': SAFE, '.env': 'A=b\n'.repeat(20000) })
    assert.ok(isRefusedIn(large, `source .env; echo a > ${NAME}`))
  })
  it('is refused where another word of the line names a variable that the file sets', () => {
    for (const line of [`source .env; echo a > $D/${NAME}`, `source .env; echo a > \${D}/${NAME}`, `source .env; echo a > "$(printenv D)/${NAME}"`, `source .env; echo a > "$D/${NAME}"`, 'source .env; cat $D/agent-keys/one.key']) assert.ok(isRefusedIn(withD, line), line)
    assert.equal(isRefusedIn(withD, 'source .env && docker compose up'), false)
  })
  it('is refused where the variable is used by a redirection or given a second name', () => {
    for (const line of ['source .env; cat "${!X}/agent-keys/one.key"', 'source .env; export N=D; cat $N/agent-keys/one.key', 'source .env; cat < $D/agent-keys/one.key', 'source .env; bash <<EOF\ncat $D/agent-keys/one.key\nEOF']) assert.ok(isRefusedIn(withD, line), line)
    for (const line of ['cat "${!X}/agent-keys/one.key"', 'export N=D; cat $N/agent-keys/one.key', 'cat < $D/agent-keys/one.key']) assert.equal(isRefusedIn(withD, `true; ${line}`), false, line)
  })
  it('is refused where the file sets the variable that says where a later `cd` goes', () => {
    mkdirSync(join(ROOT, 'side', 'a', 'deep'), { recursive: true })
    const byCdpath = project({ 'compose.yaml': SAFE, '.env': `CDPATH=${join(ROOT, 'side', 'a')}\n` })
    const byHome = project({ 'compose.yaml': SAFE, '.env': `HOME=${join(ROOT, 'side', 'a', 'deep')}\n` })
    assert.ok(isRefusedIn(byCdpath, 'source .env; cd deep; cat ../../../agent-keys/one.key'))
    assert.ok(isRefusedIn(byHome, 'source .env; cd; cat ../../../agent-keys/one.key'))
    const plain = project({ 'compose.yaml': SAFE, '.env': 'A=b\n', 'sub/x': '' })
    assert.equal(isRefusedIn(plain, 'source .env; cd sub; docker compose up'), false)
  })
  it('is refused where something in front of the command or the search path can make it read another file', () => {
    for (const line of [`export PATH=/x; source .env; echo a > ${NAME}`, `export PATH; source .env; echo a > ${NAME}`, `PATH=/x source .env; echo a > ${NAME}`, `command source .env; echo a > ${NAME}`]) assert.ok(isRefusedIn(folder, line), line)
    const before = process.env.PATH
    const bin = project({ '.env': 'cd /\n' })
    try {
      process.env.PATH = `${bin}:${before ?? ''}`
      assert.ok(isRefusedIn(folder, `source .env; echo a > ${NAME}`))
      assert.equal(isRefusedIn(folder, 'source ./.env; docker compose up'), false)
    } finally {
      process.env.PATH = before
    }
  })
})

describe('what a line copies beside a command that reads files of services', () => {
  const SAFE = 'services:\n  w:\n    image: x\n'
  const folder = project({ 'compose.yaml': SAFE, 'd/compose.yaml': SAFE, 'd/x': '', 'dist/a.js': '', 'a.sql': '' })
  it('lets a copy by a pattern through where the last part of the pattern cannot stand for a name that is read', () => {
    for (const line of ['cp *.sql ./ && docker compose up', 'cp dist/*.js . && docker compose up', 'cp a.sql . && docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('is refused where it can', () => {
    for (const line of ['cp d/* . && docker compose up', 'cp "$F" . && docker compose up', 'cp d/. . && docker compose up', 'cp *.yaml . && docker compose up', 'cp *.y* . && docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('reads a set of characters and a group of names as the shell does', () => {
    for (const line of ['cp {logo,icon}.png . && docker compose up', 'cp [!a]*.sql . && docker compose up', 'cp [a-b]*.sql . && docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
    for (const line of ['cp compos?.yaml . && docker compose up', 'cp */. . && docker compose up', 'cp {compose,x}.yaml . && docker compose up', 'cp [c]ompose.yaml . && docker compose up', 'cp [^a]ompose.yaml . && docker compose up', 'cp [!x]ompose.yaml . && docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
})

describe('the move to the top folder of the working tree', () => {
  const SAFE = 'services:\n  w:\n    image: x\n'
  const top = project({ 'compose.yaml': SAFE, '.git/HEAD': '', 'sub/x': '' })
  const moved = project({ 'compose.yaml': SAFE, '.git/HEAD': '', '.git/config': '[core]\n\tworktree = /elsewhere\n', 'sub/x': '' })
  const TO_TOP = 'cd "$(git rev-parse --show-toplevel)" && docker compose up'
  it('is followed where nothing in the line or in the repository changes what git answers', () => {
    assert.equal(isRefusedIn(join(top, 'sub'), TO_TOP), false)
  })
  it('is not followed where the line sets a variable of git, defines a function or an alias, or changes the configuration', () => {
    for (const line of [`export GIT_WORK_TREE=/x && ${TO_TOP}`, `GIT_DIR=/x; ${TO_TOP}`, `git() { echo x; }; ${TO_TOP}`, `alias git=echo; ${TO_TOP}`, `git config core.worktree /x; ${TO_TOP}`]) assert.ok(isRefusedIn(join(top, 'sub'), line), line)
  })
  it('is not followed where the configuration of the repository moves its working tree', () => {
    assert.ok(isRefusedIn(join(moved, 'sub'), TO_TOP))
  })
})

describe('files that are only mounted', () => {
  it('do not stand for a file of services that is read later, and the file that is read later is read with the limits of one', () => {
    const many = Array.from({ length: 700 }, (_, at) => `      - ./p${at}:/x`).join('\n')
    const hidden = project({ 'compose.yaml': 'include:\n  - a.yaml\n  - last.yaml\n', 'a.yaml': 'services:\n  w:\n    volumes:\n      - ./m.yaml:/m\n', 'm.yaml': 'include:\n  - last.yaml\n', 'last.yaml': `services:\n  w:\n    volumes:\n${many}\n      - ${KEYS}:/k\n` })
    assert.ok(isRefusedIn(hidden, 'docker compose up'))
  })
})

describe('a variable that the program reads, set in other ways', () => {
  const folder = project({ 'compose.yaml': 'services:\n  w:\n    image: x\n', '.env': 'A=b\n' })
  it('is refused where it is set by a loop, by an addition or by an element', () => {
    for (const line of ['export COMPOSE_FILE; for COMPOSE_FILE in x.yaml; do docker compose up; done', 'export COMPOSE_FILE; select COMPOSE_FILE in x.yaml; do docker compose up; done', 'export COMPOSE_FILE; COMPOSE_FILE+=:x.yaml; docker compose up', 'export COMPOSE_FILE; COMPOSE_FILE[0]=x.yaml; docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is let through where the line only names it', () => {
    for (const line of ['echo COMPOSE_FILE; docker compose up', 'grep COMPOSE_PROJECT .env; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
})

describe('a command that find runs in the folder of each file it finds', () => {
  const folder = project({ 'd/compose.yaml': `services:\n  w:\n    volumes:\n      - ${KEYS}:/k\n`, 'd/x': '', 'ok/compose.yaml': 'services:\n  w:\n    image: x\n' })
  it('is refused, as the folders it runs in are below the ones the line names', () => {
    for (const line of ['find . -name compose.yaml -execdir docker compose up \\;', 'find d -name compose.yaml -execdir docker compose up \\;', 'find ok -name compose.yaml -execdir docker compose up \\;', 'find ok -name compose.yaml -okdir docker compose up \\;', "find . -name x -execdir sh -c 'docker compose up' \\;", 'find . -name x -execdir sh -c "cd x && docker compose up" \\;']) assert.ok(isRefusedIn(folder, line), line)
  })
})

describe('shortened options and options with values', () => {
  const folder = project({ 'compose.yaml': 'services:\n  w:\n    image: x\n' })
  it('refuses an archive that is taken out by a shortened option, and a zip that is not only listed', () => {
    for (const line of ['tar --ext -f a.tar; docker compose up', 'unzip a.zip -dsplit; docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
})

describe('a folder that is copied in', () => {
  it('is refused where it holds more entries than are looked through', () => {
    const files = Object.fromEntries(Array.from({ length: 2100 }, (_, at) => [`big/f${at}`, '']))
    const folder = project({ 'compose.yaml': 'services: {}\n', ...files })
    assert.ok(isRefusedIn(folder, 'cp -r big . && docker compose up'))
  })
})

describe('an archive that a line only makes or lists', () => {
  it('is let through where the file is given as `-`', () => {
    const folder = project({ 'compose.yaml': 'services: {}\n', 'src/a': '' })
    for (const line of ['tar -cf - src | gzip > out.tgz; docker compose up', 'tar -tf a.tar; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
})

describe('a file that is only mounted', () => {
  it('is not held to the limits of a file of services: the paths beyond the first ones and a long list of includes are let go', () => {
    const many = Array.from({ length: 700 }, (_, at) => `./p${at}`).join(', ')
    const includes = Array.from({ length: 70 }, (_, at) => `  - i${at}.yaml`).join('\n')
    const folder = project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ./m.yaml:/m\n      - ./n.yaml:/n\n', 'm.yaml': `rules: [${many}, ${KEYS}]\n`, 'n.yaml': `include:\n${includes}\n` })
    assert.equal(isRefusedIn(folder, 'docker compose up'), false)
  })
})

describe('the reach of the reading', () => {
  it('takes the default of a variable that is set by `:=`, and reads the files that a key names whatever they are called', () => {
    assert.ok(isRefusedIn(project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ${U:=../agent-keys}:/in\n' }), 'docker compose up'))
    assert.ok(isRefusedIn(project({ 'compose.yaml': 'secrets:\n  k:\n    file: s.txt\n', 's.txt': RELATIVE }), 'docker compose up'))
    assert.equal(isRefusedIn(project({ 'compose.yaml': 'secrets:\n  k:\n    file: gone.txt\n' }), 'docker compose up'), false)
  })
  it('is refused where the file of settings is there and cannot be read', () => {
    const folder = project({ 'compose.yaml': 'services: {}\n' })
    mkdirSync(join(folder, '.env'))
    assert.ok(isRefusedIn(folder, 'docker compose up'))
  })
  it('resolves a relative path from the project folder as well as from the folder of the file', () => {
    const folder = project({ 'x.yaml': 'services:\n  w:\n    volumes:\n      - ../../../agent-keys:/in\n', 'deep/er/.keep': '' })
    assert.ok(isRefusedIn(folder, 'docker compose --project-directory deep/er -f x.yaml up'))
  })
  it('ends where two files include each other', () => {
    assert.equal(isRefusedIn(project({ 'compose.yaml': 'include:\n  - b.yaml\n', 'b.yaml': 'include:\n  - compose.yaml\n' }), 'docker compose up'), false)
  })
})

describe('a line that writes a file of settings before it starts the services', () => {
  const folder = project({ 'compose.yaml': 'services:\n  w:\n    volumes:\n      - ${D}:/in\n', 'x.env': 'A=b\n', 'k.env': `D=${KEYS}\n` })
  it('is judged for the text that the line shows, and refused where the line does not show it', () => {
    for (const line of [`echo D=${KEYS} > .env && docker compose up`, `printf 'D=%s' ${KEYS} >> .env; docker compose up`, 'echo COMPOSE_FILE=x.yaml >> .env && docker compose up', 'cp k.env .env && docker compose up', `cat <<EOF > .env\nD=${KEYS}\nEOF\ndocker compose up`, 'curl -s h > .env; docker compose up', 'cat x.env | tr a b > .env; docker compose up', 'cp ../elsewhere.env .env && docker compose up && true']) {
      assert.equal(isRefusedIn(folder, line), !line.endsWith('&& true'), line)
    }
  })
  it('is let through for the everyday forms', () => {
    for (const line of ['cp x.env .env && docker compose up -d', 'echo A=b >> .env; docker compose up -d', "sed -i 's/a/b/' .env && docker compose up", 'touch .env; docker compose up']) assert.equal(isRefusedIn(folder, line), false, line)
  })
})

describe('a line that puts a file of services in the folder', () => {
  const folder = project({ 'sub/compose.yaml': 'services: {}\n', 'compose.yaml': 'services: {}\n', 'b.yaml': 'services: {}\n' })
  it('is refused where it copies, moves or syncs a file or a folder into the working folder', () => {
    for (const line of ['cp sub/compose.yaml . && docker compose up', 'cp sub/compose.yaml "$PWD"; docker compose up', 'mv -f sub/compose.yaml . ; docker compose up', 'cp -R sub/ . && docker compose up', 'rsync -a sub/ . && docker compose up', 'cp sub/compose.yaml ./ && docker compose up']) assert.ok(isRefusedIn(folder, line), line)
  })
  it('is refused where it writes a file that an included file names', () => {
    const included = project({ 'compose.yaml': 'include:\n  - b.yaml\n', 'b.yaml': 'services: {}\n' })
    for (const line of ['cat ../evil.yaml > b.yaml; docker compose up', 'cp ../evil.yaml b.yaml; docker compose up']) assert.ok(isRefusedIn(included, line), line)
  })
})
