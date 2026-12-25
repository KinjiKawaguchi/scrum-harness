import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { withoutWebPaths, withoutWebPathsOfInput } from '../src/hooks/pod-web-paths.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** A folder of its own, with the folder of the keys and the store in it: the root folder of the machine holds both. */
const ROOT = mkdtempSync(join(tmpdir(), 'pod-web-paths-'))
const KEYS = join(ROOT, 'agent-keys')
mkdirSync(KEYS)
const FOLDER = join(ROOT, 'app')
mkdirSync(FOLDER)
let counter = 0
/** The name of a new file in the folder with the text. */
function fileOf(text: string, ending = 'yaml'): string {
  counter += 1
  const name = `file-${counter}.${ending}`
  writeFileSync(join(FOLDER, name), text)
  return name
}
const isRefused = (command: string): boolean =>
  selfGuardReason({ tool_name: 'Bash', cwd: FOLDER, tool_input: { command } }, paths(join(ROOT, 'scrum')), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true }) !== null
const isPodRefused = (text: string): boolean => isRefused(`podman kube play ${fileOf(text)}`)

/** A pod whose container has the lines, and whose volume mounts the folder. */
const pod = (lines: string, folder = '/var/data'): string => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: p\nspec:\n  containers:\n  - name: c\n    image: x\n${lines}  volumes:\n  - name: d\n    hostPath:\n      path: ${folder}\n`
/** A pod whose volume is written with the lines right below the name of the volume. */
const volume = (lines: string): string => `apiVersion: v1\nkind: Pod\nspec:\n  volumes:\n  - name: d\n${lines}`

const PROBES: readonly (readonly [string, string])[] = [
  ['the path first', '    livenessProbe:\n      httpGet:\n        path: /\n        port: 80\n'],
  ['the path last', '    readinessProbe:\n      httpGet:\n        port: 80\n        scheme: HTTP\n        path: /\n      periodSeconds: 5\n'],
  ['a path in double quotes', '    livenessProbe:\n      httpGet:\n        port: "80"\n        path: "/"\n'],
  ['a path in single quotes', "    livenessProbe:\n      httpGet:\n        host: 'example.com'\n        path: '/'\n"],
  ['headers in front of the path', '    startupProbe:\n      httpGet:\n        httpHeaders:\n        - name: Accept\n          value: text/html\n        path: /\n        port: http\n'],
  ['headers indented below their key', '    startupProbe:\n      httpGet:\n        httpHeaders:\n          - name: Host\n            value: example.com\n        path: /\n'],
  ['a comment on every line', '    livenessProbe:\n      httpGet: # asks the server\n        # the start page\n        port: 80 # of the container\n\n# at the margin\n        path: / # the start page\n'],
  ['lines that end as on Windows', '    livenessProbe:\r\n      httpGet:\r\n        port: 80\r\n        path: /\r\n'],
  ['a hook', '    lifecycle:\n      postStart:\n        httpGet:\n          path: /\n          port: 80\n      preStop:\n        httpGet:\n          path: /\n          port: 80\n'],
  ['two probes', '    livenessProbe:\n      httpGet:\n        path: /\n    readinessProbe:\n      httpGet:\n        path: /\n'],
  ['braces', '    livenessProbe:\n      httpGet: {path: /, port: 80}\n'],
  ['braces with the path last', '    livenessProbe:\n      httpGet: { port: 80, scheme: HTTP, path: / }\n'],
  ['braces in braces', '    livenessProbe: {httpGet: {port: "80", path: "/"}, periodSeconds: 5}\n'],
  ['braces with single quotes', "    livenessProbe: {'httpGet': {'port': '80', 'path': '/'}}\n"],
  ['braces over lines', '    livenessProbe:\n      httpGet: {\n        port: 80,\n        path: /\n      }\n'],
  ['a folder of the machine as the path', `    livenessProbe:\n      httpGet:\n        path: ${ROOT}\n        port: 80\n`],
  ['a path with a question', '    livenessProbe:\n      httpGet:\n        path: /?full=1&x=a%20b\n        port: 80\n'],
]

/** The volumes of a pod that mount the root folder beside words that a probe has too, and paths below a key that is not that of a request. */
const MOUNTS: readonly (readonly [string, string])[] = [
  ['the plain form', '    hostPath:\n      path: /\n'],
  ['its kind in front', '    hostPath:\n      type: Directory\n      path: /\n'],
  ['quotes', '    hostPath:\n      path: "/"\n'],
  ['braces', '    hostPath: {path: /, type: Directory}\n'],
  ['json', '    hostPath: {"type": "Directory", "path": "/"}\n'],
  ['a probe that ends in front of it', '    x:\n      httpGet:\n        port: 80\n    hostPath:\n      path: /\n'],
  ['a request that ends in front of it, the path as deep as its entries', '    x:\n      httpGet:\n        port: 80\n    hostPath:\n        path: /\n'],
  ['a request level with it', '    httpGet:\n      port: 80\n    hostPath:\n      path: /\n'],
  ['a map with no entry in front of it', '    x:\n      httpGet:\n    hostPath:\n      path: /\n'],
  ['a path level with the key of the request', '    hostPath:\n      httpGet:\n      path: /\n'],
  ['a path less deep than the entries of the request', '    hostPath:\n      httpGet:\n          port: 80\n      path: /\n'],
  ['a mount inside the request', '    x:\n      httpGet:\n        port: 80\n        hostPath:\n          path: /\n'],
  ['a mount inside the request, its key first', '    x:\n      httpGet:\n        hostPath:\n          path: /\n'],
  ['a mount in a list inside the request', '    x:\n      httpGet:\n        port: 80\n        list:\n        - hostPath:\n            path: /\n'],
  ['a comment that names the request', '    hostPath:\n      # httpGet:\n        path: /\n'],
  ['a comment behind the key', '    hostPath: # httpGet:\n      path: /\n'],
  ['a comment that opens a brace', '    hostPath: { # httpGet: {\n      path: /, type: Directory }\n'],
  ['a comment that opens a brace, with entries', '    hostPath: { type: Directory, # "httpGet": {\n      "path": "/" }\n'],
  ['a quoted text that names the request', '    hostPath: {a: "\n      httpGet:\n        b", path: /}\n'],
  ['a quoted text that ends in an entry', '    hostPath: {a: "\n      httpGet:\n        b: ", c: d,\n        path: /\n      }\n'],
  ['a quoted text that ends in what looks like a comment', '    hostPath: {a: "\n      httpGet: # ",\n        path: /\n      }\n'],
  ['a quoted text that ends in such a comment, single quotes', "    hostPath: {a: '\n      httpGet: # ',\n        path: /\n      }\n"],
  ['a quoted text that opens a brace', '    hostPath: {a: "httpGet: {", path: /}\n'],
  ['a quoted text that opens a brace, with an entry', '    hostPath: {a: "httpGet: {port: 80", path: /}\n'],
  ['a map given to the mount by an anchor', '    x:\n      httpGet: &a\n        path: /\n    hostPath: *a\n'],
  ['an anchor on a line of its own', '    x:\n      httpGet:\n        &a\n        path: /\n    hostPath: *a\n'],
  ...['\r', '\u0085', '\u2028', '\u2029'].map((mark): readonly [string, string] => [`an anchor behind ${JSON.stringify(mark)} in a comment`, `    x:\n      httpGet: # note${mark}        &a\n        path: /\n    hostPath: *a\n`]),
  ['an anchor on the path', '    x:\n      httpGet:\n        path: &a /\n    hostPath:\n      path: *a\n'],
  ['an anchor in braces', '    x: {httpGet: &a {path: /}}\n    hostPath: *a\n'],
  ['another key that ends in the name', '    x_httpGet: {path: /}\n'],
  ['another key that starts with the name', '    httpGetter:\n      path: /\n'],
  ['a key of the request in a list', '    paths:\n      hostPath:\n        path: /\n'],
  ['a path below a key with the name of a list', '    paths:\n      path: /\n'],
  ['a list below the key of the request', '    x:\n      httpGet:\n        - path: /\n'],
  ['a mount in an item of a list of paths', '    paths:\n    - path: api\n      hostPath:\n        path: /\n'],
  ['a mount in an item that is less deep than the one in front', '    paths:\n    -   x: b\n    - hostPath:\n        path: /\n'],
  ['a path level with the items of a list of paths', '    paths:\n      - x: b\n      path: /\n'],
  ['a mount behind a list of paths', '    paths:\n    - path: api\n    hostPath:\n      path: /\n'],
]

const INGRESS = (rules: string): string => `${pod('')}---\napiVersion: networking.k8s.io/v1\nkind: Ingress\nspec:\n  rules:\n  - http:\n${rules}`
const BACKEND = 'backend:\n            service:\n              name: p\n              port:\n                number: 80\n'

describe('a path that a file of pods has for a web request', () => {
  for (const [name, lines] of PROBES) it(`is no folder of the machine: ${name}`, () => assert.equal(isPodRefused(pod(lines)), false))

  it('is no folder of the machine in a pod that is written as json', () => {
    const json = { apiVersion: 'v1', kind: 'Pod', spec: { containers: [{ name: 'c', image: 'x', livenessProbe: { httpGet: { path: '/', port: 80 } }, readinessProbe: { httpGet: { port: 80, path: '/' } } }] } }
    for (const text of [JSON.stringify(json), JSON.stringify(json, null, 2)]) assert.equal(isRefused(`podman kube play ${fileOf(text, 'json')}`), false, text)
  })

  it('is no folder of the machine in the rules of an ingress', () => {
    assert.equal(isPodRefused(INGRESS(`      paths:\n      - path: /\n        pathType: Prefix\n        ${BACKEND}      - path: /api\n        pathType: Prefix\n      - pathType: Prefix\n        path: /\n`)), false)
    assert.equal(isPodRefused(INGRESS('      paths:\n        - path: /\n          pathType: Prefix\n')), false)
    assert.equal(isPodRefused(INGRESS('      paths:\n      -   path: /\n          pathType: Prefix\n      - path: /\n        pathType: Prefix\n')), false)
  })

  it('is no folder of the machine in a pod that is given by the input', () => {
    const text = pod(PROBES[0]?.[1] as string)
    assert.equal(isRefused(`podman kube play - <<'EOF'\n${text}EOF`), false)
    assert.equal(isRefused(`podman kube play - < ${fileOf(text)}`), false)
    assert.equal(isRefused(`podman kube play - <<< '${text}'`), false)
  })

  it('does not hide a mount of the root folder in the same file', () => {
    for (const [name, lines] of PROBES) assert.ok(isPodRefused(pod(lines, '/')), name)
    assert.ok(isPodRefused(`${volume('    hostPath:\n      path: /\n')}---\n${INGRESS('      paths:\n      - path: /\n')}`))
  })

  it('does not hide a mount of the folder of the keys, whatever the path of the request is', () => {
    for (const [name, lines] of PROBES) assert.ok(isPodRefused(pod(lines, KEYS)), name)
  })
})

describe('a path that a file of pods has below another key', () => {
  for (const [name, lines] of MOUNTS) it(`is judged as a folder of the machine: ${name}`, () => assert.ok(isPodRefused(volume(lines))))

  it('is judged in a pod that is given by the input', () => {
    const text = volume('    hostPath:\n      path: /\n')
    assert.ok(isRefused(`podman kube play - <<'EOF'\n${text}EOF`))
    assert.ok(isRefused(`podman kube play - < ${fileOf(text)}`))
    assert.ok(isRefused(`podman kube play - <<< '${text}'`))
  })

  it('is judged where the input is made of several texts, the first of which ends in the line of the key', () => {
    for (const [front, behind] of [['    hostPath: #', ' httpGet:\n      path: /\n'], ['    hostPath:\n      ', 'httpGet:\n      path: /\n'], ['    hostPath: { #', 'httpGet: {\n      path: /, type: Directory }\n']] as const) {
      const text = volume(front)
      const [a, b] = [fileOf(text), fileOf(behind)]
      const lines = [`podman kube play - < ${a} < ${b}`, `cat ${a} | podman kube play - < ${b}`, `exec 3< ${a}; podman kube play - <&3 < ${b}`, `podman kube play - < ${b} <<'EOF'\n${text}\nEOF`, `podman kube play - < ${a} <<< '${behind}'`, `cat ${a} | podman kube play - <<'EOF'\n${behind}EOF`]
      for (const line of lines) assert.ok(isRefused(line), line)
    }
  })

  it('is judged where the shell makes a part of the text', () => {
    const texts = (folder: string): readonly string[] => [
      `    hostPath: # \\\n      httpGet:\n        path: ${folder}\n`,
      `    hostPath: { $X httpGet: {\n      path: ${folder}, type: Directory }\n`,
      `    hostPath: { \`cat x\` httpGet: {\n      path: ${folder}, type: Directory }\n`,
    ]
    const linesOf = (folder: string): readonly string[] => [...texts(folder).map((text) => `podman kube play - <<EOF\n${volume(text)}EOF`), `podman kube play - <<< "${volume(texts(folder)[1] as string)}"`]
    for (const line of linesOf('/')) assert.ok(isRefused(line), line)
    for (const line of linesOf('/var/data')) assert.equal(isRefused(line), false, line)
  })
})

describe('a file that is not one of pods', () => {
  it('is judged for the root folder below any key', () => {
    const name = fileOf('services:\n  web:\n    image: i\n    x:\n      httpGet:\n        path: /\n')
    assert.ok(isRefused(`docker compose -f ${name} up`))
    assert.ok(isRefused(`docker compose -f - up < ${name}`))
  })
})

describe('the text of a file of pods without the paths of requests', () => {
  it('is the same but for the value of each such path', () => {
    assert.equal(withoutWebPaths('httpGet:\n  path: / # note\n  port: 80\nhostPath:\n  path: /\n'), 'httpGet:\n  path: # note\n  port: 80\nhostPath:\n  path: /\n')
    assert.equal(withoutWebPaths('{"httpGet": {"port": 80, "path": "/"}, "hostPath": {"path": "/"}}'), '{"httpGet": {"port": 80, "path": }, "hostPath": {"path": "/"}}')
    for (const text of ['', '\n', '# httpGet: {path: /}\n', 'paths: [/]\n', 'httpGet:\n  path: a\n', ...MOUNTS.map(([, lines]) => volume(lines))]) assert.equal(withoutWebPaths(text), text, text)
  })

  it('keeps the first line of what is read from the input', () => {
    for (const text of ['{"httpGet": {"path": "/"}}', 'httpGet:\n  path: /\n', 'httpGet: {\n  path: /}\n', 'paths:\n- path: /\n', '']) assert.equal(withoutWebPathsOfInput(text), text, text)
    assert.equal(withoutWebPathsOfInput('x:\n  httpGet:\n    path: /\ny: {httpGet: {path: /}}'), 'x:\n  httpGet:\n    path:\ny: {httpGet: {path: }}')
  })

  it('is made in little time from a long file', () => {
    const block = '      httpGet:\n        port: 80\n        path: /\n'
    const flow = '"httpGet":{"port":80,"path":"/"},'
    const deep = Array.from({ length: 600 }, (_, at) => `${' '.repeat(at)}httpGet:\n`).join('')
    const started = performance.now()
    for (const text of [block.repeat(4000), flow.repeat(7000), deep, 'httpGet: {'.repeat(20_000), `httpGet: {${'a: b, '.repeat(40_000)}`, `httpGet:\n${'  a: b\n'.repeat(35_000)}`, `httpGet:${' '.repeat(200_000)}x`, `  a: ${'b '.repeat(100_000)}"`]) withoutWebPaths(text)
    assert.ok(performance.now() - started < 2000)
  })
})
