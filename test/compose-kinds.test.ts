import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { givenOf, kindOf } from '../src/hooks/compose-kinds.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A folder of its own, the folder of the keys and the store beside it: nothing outside this folder is read. */
const ROOT = mkdtempSync(join(tmpdir(), 'compose-kinds-'))
const KEYS = join(ROOT, 'agent-keys')
const STORE = join(ROOT, 'scrum')
mkdirSync(KEYS)
let counter = 0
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

writeFileSync(join(ROOT, 'pod-ok.yaml'), 'apiVersion: v1\nkind: Pod\nspec:\n  volumes:\n  - name: d\n    hostPath:\n      path: /var/data\n')
const pod = (path: string): string => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: p\nspec:\n  containers:\n  - name: c\n    image: x\n  volumes:\n  - name: d\n    hostPath:\n      path: ${path}\n`
const target = (context: string): string => `target "app" {\n  context = "${context}"\n}\n`
const SAFE_COMPOSE = 'services:\n  web:\n    image: i\n'

const KUBE_PROGRAMS = ['podman kube play', 'podman play kube', 'sudo podman kube play', 'podman --remote kube play', 'PODMAN_X=1 podman kube play --replace --start=false']
const BAKE_PROGRAMS = ['docker buildx bake', 'docker bake', 'docker --context c buildx --builder b bake', 'docker buildx bake --print --no-cache']

describe('the words of a command that plays a pod or bakes targets', () => {
  it('are told by the subcommand, behind the options of the program', () => {
    for (const line of ['podman kube play', 'podman play kube', 'podman --remote kube play', 'podman -c x kube play --replace', 'docker kube play x', 'docker play kube x']) assert.equal(kindOf(line.split(' '))?.kind, 'kube', line)
    for (const line of [...BAKE_PROGRAMS, 'docker-buildx bake']) assert.equal(kindOf(line.split(' '))?.kind, 'bake', line)
    for (const line of ['docker buildx --debug bake', 'docker --builder b buildx --debug bake']) assert.equal(kindOf(line.split(' '))?.kind, 'bake', line)
    for (const line of ['podman ps', 'podman kube generate x', 'docker build .', 'docker buildx build .', 'docker buildx ls', 'docker compose up', 'docker kube generate x', 'nerdctl kube play x']) assert.equal(kindOf(line.split(' ')), null, line)
  })
  it('name their files by the options that the program reads them from', () => {
    assert.deepEqual(givenOf(['podman', 'kube', 'play', '--configmap', 'a.yaml,b.yaml', '--network', 'n', 'pod.yaml'])?.files, ['a.yaml', 'b.yaml', 'pod.yaml'])
    assert.deepEqual(givenOf(['podman', 'kube', 'play', '--configmap=a.yaml', 'https://example.org/p.yaml', '-'])?.files, ['a.yaml', '-'])
    assert.deepEqual(givenOf(['docker', 'buildx', 'bake', '-f', 'a.hcl', '--file=b.hcl', '-fc.hcl', '-f', 'cwd://d.hcl', 'app'])?.files, ['a.hcl', 'b.hcl', 'c.hcl', 'd.hcl'])
    assert.deepEqual(givenOf(['docker', 'buildx', 'bake', '--set', 'app.context=../x', '--set=*.args.A=b'])?.texts, ['context = "../x"', 'args = "b"'])
    assert.deepEqual(givenOf(['docker', 'buildx', 'bake', '--set', '*.contexts.base=x', '--set', 'a.output=type=local,dest=y', '--set', '*.tags=z'])?.texts, ['context = "x"', 'context = "type=local,dest=y"', 'args = "z"'])
    assert.deepEqual(givenOf(['docker', 'buildx', 'bake', '--set', '=./x', '--set', 'noequals'])?.texts, ['args = "./x"'])
    assert.deepEqual(givenOf(['docker', 'buildx', 'bake', '-f', ''])?.files, [''])
  })
  it('start after the subcommand, whether it stands alone or after `buildx`, with a target in between', () => {
    assert.deepEqual(givenOf(['docker', 'bake', 'app', '-f', 'x.hcl'])?.files, ['x.hcl'])
    assert.deepEqual(givenOf(['docker', 'buildx', 'bake', 'app', '--file=x.hcl'])?.files, ['x.hcl'])
    assert.deepEqual(givenOf(['docker', '--builder', 'b', 'buildx', '--builder', 'c', 'bake', '-f', 'x.hcl'])?.files, ['x.hcl'])
  })
})

describe('the file of a pod that a command plays', () => {
  const folder = project({ 'pod.yaml': pod(KEYS), 'ok.yaml': pod('/var/data'), 'config.yaml': pod(KEYS) })
  it('is judged for the paths that it names, wherever the command names it', () => {
    for (const program of KUBE_PROGRAMS) {
      for (const tail of ['pod.yaml', '--down pod.yaml', 'ok.yaml pod.yaml', '--configmap pod.yaml ok.yaml', '--configmap=config.yaml ok.yaml', '--context-dir ../agent-keys ok.yaml']) {
        assert.ok(isRefusedIn(folder, `${program} ${tail}`), `${program} ${tail}`)
      }
      assert.ok(isRefusedIn(folder, `${program} - <<EOF\n${pod(KEYS)}EOF`), program)
      assert.ok(isRefusedIn(folder, `${program} - < pod.yaml`), program)
    }
  })
  it('lets through a pod that names only paths of a project, and the commands that read no pod', () => {
    for (const program of KUBE_PROGRAMS) {
      assert.equal(isRefusedIn(folder, `${program} ok.yaml`), false, program)
      assert.equal(isRefusedIn(folder, `${program} https://example.org/p.yaml`), false, program)
      assert.equal(isRefusedIn(folder, `${program} - <<EOF\n${pod('/var/data')}EOF`), false, program)
    }
    for (const line of ['podman kube generate x', 'podman ps', 'podman kube down ok.yaml']) assert.equal(isRefusedIn(folder, line), false, line)
  })
  it('is judged for the folder that the options hand to a build, and for the folder of the file where the program builds', () => {
    const here = project({ 'ok.yaml': pod('/var/data') })
    assert.ok(isRefusedIn(here, 'podman kube play --context-dir .. ok.yaml'))
    assert.ok(isRefusedIn(here, 'podman kube play --context-dir=.. ok.yaml'))
    assert.ok(isRefusedIn(here, 'podman kube play --context-dir "$X" ok.yaml'))
    assert.equal(isRefusedIn(here, 'podman kube play --context-dir . ok.yaml'), false)
    assert.equal(isRefusedIn(here, 'podman kube play ../pod-ok.yaml'), false)
    assert.ok(isRefusedIn(here, 'podman kube play --build ../pod-ok.yaml'))
    assert.equal(isRefusedIn(here, 'podman kube play --build=false ../pod-ok.yaml'), false)
  })
  it('is found behind the options of podman that take a value, and by the other names of the program', () => {
    const pods = project({ 'pod.yaml': pod(KEYS), 'ok.yaml': pod('/var/data') })
    for (const front of ['podman --connection c', 'podman --url u', 'podman --root r', 'podman --runroot r', 'podman --runtime r', 'podman --storage-driver d', 'podman --storage-opt o', 'podman --cgroup-manager m', 'podman --identity i', 'podman --module m', 'podman --tmpdir t', 'podman --volumepath v', 'podman --ssh s', 'podman --tls-cert c', 'podman --tls-key k', 'podman --tls-ca a', 'podman --tls-details d', 'podman --out o', 'podman --cpu-profile p', 'podman --memory-profile p', 'podman --default-mounts-file f', 'podman --network-config-dir d', 'podman --cdi-spec-dir d', 'podman --max-workers 4', 'podman --namespace n', 'podman --network-backend b', 'podman --registries-conf r', 'podman --pull-option o', 'podman --runtime-flag f', 'podman --events-backend e', 'podman --hooks-dir h', 'podman --conmon c', 'podman --network-cmd-path p', 'podman --imagestore i', 'podman --remote-host h', 'podman --remote-uds u', 'podman --transient-store', 'podman --remote', 'podman-remote', 'docker']) {
      assert.ok(isRefusedIn(pods, `${front} kube play pod.yaml`), front)
    }
    assert.equal(isRefusedIn(pods, 'podman --connection c kube play ok.yaml'), false)
  })
  it('read no file of targets where no file is named', () => {
    assert.equal(isRefusedIn(project({ 'docker-bake.hcl': target(KEYS) }), 'podman kube play --help'), false)
  })
  it('is judged for the folder that is built from when the program builds the images', () => {
    const built = project({ 'sub/pod.yaml': pod('/var/data') })
    assert.equal(isRefusedIn(built, 'podman kube play --build sub/pod.yaml'), false)
    assert.ok(isRefusedIn(built, 'podman kube play --build ../agent-keys/pod.yaml'))
    assert.equal(givenOf(['podman', 'kube', 'play', '--build=false', 'p.yaml'])?.isBuild, false)
  })
})

describe('the files of targets that a command bakes', () => {
  const bad = project({ 'docker-bake.hcl': target('../agent-keys'), 'safe.hcl': target('./src'), 'c.hcl': target(KEYS) })
  const good = project({ 'docker-bake.hcl': target('./src'), 'compose.yaml': SAFE_COMPOSE })
  it('are those that the program looks for in the folder, and those that the options name', () => {
    for (const program of BAKE_PROGRAMS) {
      for (const tail of ['', 'app', '-f c.hcl', '-f safe.hcl -f c.hcl', '--file=c.hcl', '-fc.hcl', '-f cwd://c.hcl']) assert.ok(isRefusedIn(bad, `${program} ${tail}`), `${program} ${tail}`)
    }
  })
  it('are judged for what the line sets on a target', () => {
    for (const program of BAKE_PROGRAMS) {
      assert.ok(isRefusedIn(bad, `${program} --set app.context=../agent-keys -f safe.hcl`), program)
      assert.ok(isRefusedIn(bad, `${program} --set '*.contexts.base=${KEYS}' -f safe.hcl`), program)
      assert.ok(isRefusedIn(bad, `${program} --set=app.output=type=local,dest=../agent-keys -f safe.hcl`), program)
    }
  })
  it('let through a project, the options that name no path, and a file that is not here', () => {
    for (const program of BAKE_PROGRAMS) {
      assert.equal(isRefusedIn(good, program), false, program)
      assert.equal(isRefusedIn(bad, `${program} -f safe.hcl --set app.args.X=1 --set '*.tags=app:latest'`), false, program)
      assert.equal(isRefusedIn(bad, `${program} -f https://example.org/x.hcl`), false, program)
    }
    for (const line of ['docker buildx ls', 'docker buildx build .', 'docker build .', 'docker compose bake', 'docker compose up']) assert.equal(isRefusedIn(bad, line), false, line)
  })
  it('are each looked for by every name that the program knows', () => {
    const NAMES = ['docker-bake.json', 'docker-bake.override.json', 'docker-bake.hcl', 'docker-bake.override.hcl', 'compose.yaml', 'docker-compose.override.yml']
    const text = (name: string): string => (name.endsWith('json') ? `{"target":{"app":{"context":"${KEYS}"}}}` : name.endsWith('hcl') ? target(KEYS) : `services:\n  web:\n    build:\n      context: ${KEYS}\n`)
    for (const name of NAMES) assert.ok(isRefusedIn(project({ [name]: text(name) }), 'docker buildx bake'), name)
  })
  it('are not read where a name is an address on the network, and are refused where a name is made by the shell', () => {
    const remote = project({ 'https:/example.org/x.hcl': target(KEYS), 'docker-bake.hcl': target(KEYS) })
    assert.equal(isRefusedIn(remote, 'docker buildx bake -f https://example.org/x.hcl'), false)
    assert.equal(isRefusedIn(remote, "docker buildx bake -f 'https://example.org/x.hcl?ref=1'"), false)
    for (const name of ["'*.hcl'", '"$FILE"', "''"]) assert.ok(isRefusedIn(remote, `docker buildx bake -f ${name}`), name)
  })
  it('are those that BUILDX_BAKE_FILE names when the line sets it, and not those that COMPOSE_FILE names', () => {
    const named = project({ 'one.hcl': target(KEYS), 'two.hcl': target('./src'), 'docker-bake.hcl': target('./src') })
    assert.ok(isRefusedIn(named, 'BUILDX_BAKE_FILE=two.hcl:one.hcl docker buildx bake'))
    assert.ok(isRefusedIn(named, 'BUILDX_BAKE_PATH_SEPARATOR=, BUILDX_BAKE_FILE=two.hcl,one.hcl docker buildx bake'))
    assert.equal(isRefusedIn(named, 'BUILDX_BAKE_FILE=two.hcl docker buildx bake'), false)
    assert.equal(isRefusedIn(named, 'COMPOSE_FILE=one.hcl docker buildx bake'), false)
  })
  it('are found by the other names of the command and by the options in front of it', () => {
    const bad = project({ 'x.hcl': target(KEYS), 'ok.hcl': target('./src') })
    for (const line of ['docker buildx f -f x.hcl', 'docker-buildx f -f x.hcl', 'docker-buildx --builder b bake -f x.hcl', 'docker-buildx -D bake -f x.hcl', 'docker --config c buildx f -f x.hcl']) assert.ok(isRefusedIn(bad, line), line)
    for (const line of ['docker buildx f -f ok.hcl', 'docker-buildx -D bake -f ok.hcl']) assert.equal(isRefusedIn(bad, line), false, line)
  })
  it('refuse a line that writes a file that the program looks for, and then runs it', () => {
    const here = project({ 'x.hcl': target('./src') })
    for (const name of ['docker-bake.json', 'docker-bake.override.json', 'docker-bake.hcl', 'docker-bake.override.hcl']) {
      assert.ok(isRefusedIn(here, `cp x.hcl ${name} && docker buildx bake`), name)
      assert.equal(isRefusedIn(here, `cp x.hcl ${name} && docker buildx build .`), false, name)
    }
    assert.ok(isRefusedIn(here, 'cp x.hcl y.hcl; docker buildx bake -f y.hcl'))
  })
  it('include the files of services that the program reads, as `compose bake` does', () => {
    const composed = project({ 'compose.yaml': `services:\n  web:\n    build:\n      context: ${KEYS}\n` })
    for (const line of ['docker buildx bake', 'docker compose bake']) assert.ok(isRefusedIn(composed, line), line)
  })
})
