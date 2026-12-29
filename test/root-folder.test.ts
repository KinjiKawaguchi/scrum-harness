import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { writeShellPatterns } from '../src/cli-commands.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { paths } from '../src/store.ts'
import { config as base } from './helpers.ts'

/**
 * The root folder holds every other folder, the one of the keys among them. Each program that the harness's machines have to copy, archive, search or mount a folder is asked through
 * bin/scrum, as a member's session asks it, with the root folder and with a folder of the project.
 */
const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-root-folder-home-')))
const STATE = join(HOME, '.claude', 'scrum')
const PROJECT = join(realpathSync(mkdtempSync(join(tmpdir(), 'scrum-root-folder-project-'))), 'app')
const KEYS = join(HOME, 'held', 'keys')
for (const folder of [STATE, PROJECT, KEYS]) mkdirSync(folder, { recursive: true })

const team = { ...base, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] } }
writeFileSync(join(STATE, 'config.json'), JSON.stringify(team))
writeShellPatterns(paths(STATE), parseConfig(team) as Config, { actions: bashActionReader(base) })

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
function answer(command: string): Promise<string> {
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME, SCRUM_STATE_DIR: STATE, SCRUM_NAME: 'SWE1' }
  return new Promise((resolve, reject) => {
    const child = execFile('/bin/sh', [BIN, 'hook', 'PreToolUse'], { env, encoding: 'utf8', timeout: 60_000 }, (error, stdout) => (error === null ? resolve(stdout) : reject(error)))
    child.stdin?.end(JSON.stringify({ session_id: 'sid-1', cwd: PROJECT, tool_name: 'Bash', tool_input: { command }, tool_use_id: 't' }))
  })
}

/** The answers for the lines, a few asked at a time, each with its line. */
async function answers(lines: readonly string[]): Promise<readonly (readonly [string, string])[]> {
  const AT_ONCE = 4
  const found: (readonly [string, string])[] = []
  for (let at = 0; at < lines.length; at += AT_ONCE) found.push(...(await Promise.all(lines.slice(at, at + AT_ONCE).map(async (line) => [line, await answer(line)] as const))))
  return found
}

const COPIES = (from: string): readonly string[] => [
  `cp -r ${from} out`, `gcp -a ${from} out`, `rsync -a ${from} out`, `rsync -a ${from} host:/x`, `scp -r ${from} host:/x`, `sftp -b - host <<E\nput -r ${from}\nE`, `ditto ${from} out`,
  `mv ${from} out`, `ln -s ${from} out`, `gsutil cp -r ${from} gs://b`, `gsutil rsync -r ${from} gs://b`, `gcloud storage cp -r ${from} gs://b`, `aws s3 cp --recursive ${from} s3://b`,
  `aws s3 sync ${from} s3://b`, `kubectl cp ${from} pod:/x`,
]
const ARCHIVES = (from: string): readonly string[] => [
  `tar czf out.tgz ${from}`, `tar -C ${from} -cf out.tar .`, `bsdtar -cf out.tar ${from}`, `gtar -cf out.tar ${from}`, `zip -r out.zip ${from}`, `pax -w -f out.pax ${from}`,
  `pax -rw ${from} out`, `find ${from} -depth | cpio -o`, `hdiutil create -srcfolder ${from} out.dmg`, `hdiutil create -srcdir ${from} out.dmg`, `xar -cf out.xar ${from}`, `mksquashfs ${from} out.sqfs`, `xorriso -as mkisofs -o out.iso ${from}`,
  `cd ${from} && tar czf /tmp/o.tgz .`,
]
const SEARCHES = (from: string): readonly string[] => [
  `grep -r x ${from}`, `egrep -r x ${from}`, `fgrep -r x ${from}`, `zgrep -r x ${from}`, `rg x ${from}`, `ag x ${from}`, `fd x ${from}`, `fdfind x ${from}`, `find ${from} -name x`,
  `diff -r ${from} out`, `diff -urN ${from} out`, `diff --recursive ${from} out`, `cd ${from} && grep -r x`, `cd ${from} && rg x`,
]
const MOUNTS = (from: string): readonly string[] => [
  `docker run -v ${from}:/host img ls`, `docker run --volume=${from}:/host:ro img ls`, `docker run --mount type=bind,source=${from},target=/host img ls`, `docker build ${from}`,
  `sudo mount --bind ${from} /mnt/m`, `mount -o rbind,ro ${from} /mnt/m`, `bwrap --ro-bind ${from} /host cat /host/x`, `bwrap --bind ${from} /host git status`,
  `bwrap --bind-try ${from} /host ls`, `bwrap --dev-bind ${from} /host ls`, `bwrap --dev-bind-try ${from} /host ls`, `bwrap --ro-bind-try ${from} /host ls`,
  `mount -B ${from} /mnt/m`, `mount -R ${from} /mnt/m`, `mount --rbind ${from} /mnt/m`, `mount -t none -o bind ${from} /mnt/m`, `mount --options ro,bind ${from} /mnt/m`,
  `singularity run --bind /opt/a:/a,${from}:/host img`,
  `singularity exec -B ${from}:/host img ls`, `apptainer run --mount type=bind,source=${from},target=/host img`, `lxc config device add c d disk source=${from} path=/host`,
]
const ALL = (from: string): readonly string[] => [...COPIES(from), ...ARCHIVES(from), ...SEARCHES(from), ...MOUNTS(from)]

describe('a line that is given the root folder', () => {
  for (const [kind, lines] of [['copies it', COPIES], ['archives it', ARCHIVES], ['searches it', SEARCHES], ['mounts it', MOUNTS]] as const) {
    it(`is refused where a program ${kind}`, async () => {
      for (const [line, said] of await answers(lines('/'))) assert.match(said, /"permissionDecision":"deny"/, line)
    })
  }

  it('is refused however the root folder is written, and by a pattern of what it holds', async () => {
    const written = ['//', '/.', '"/"', '/*'].flatMap((root) => [`cp -r ${root} out`, `rsync -a ${root} out`, `grep -r x ${root}`, `tar czf out.tgz ${root}`])
    for (const [line, said] of await answers(written)) assert.match(said, /"permissionDecision":"deny"/, line)
  })

  it('is judged as a pattern of the folders above the keys, wherever the folder is', async () => {
    const above = `${dirname(dirname(HOME))}/*`
    for (const [line, said] of await answers([`cp -r ${above} out`, `rg x ${above}`, `tar czf out.tgz ${above}`])) assert.match(said, /"permissionDecision":"deny"/, line)
  })
})

describe('the same lines with a folder of the project', () => {
  it('go through', async () => {
    for (const [line, said] of await answers(ALL(PROJECT))) assert.equal(said, '', line)
  })

  it('go through where the root folder is only listed, or a part of another word', async () => {
    const lines = [
      'ls /', `du -sh ${PROJECT}`, 'diff a.txt /', `cp a.txt ${PROJECT}/`, 'echo a / b', `mount /dev/disk1 ${PROJECT}/m`, 'sudo mount -o remount,rw /',
      'bwrap --ro-bind / / ls', 'bwrap --dev-bind / / npm test', 'chroot / cp a.txt b.txt',
    ]
    for (const [line, said] of await answers(lines)) assert.equal(said, '', line)
  })

  it('go through where the root folder is what a search looks for, and no folder that it reads', async () => {
    const lines = ["grep -v '//' src/a.ts", 'grep -rn "///" src', 'rg / src', "egrep -e '//' -rn src", 'fd / src', "grep -rn -- '//' src", "cat a.ts | grep -v '//' | head"]
    for (const [line, said] of await answers(lines)) assert.equal(said, '', line)
  })

  it('are refused where the root folder is searched for itself, or for a pattern given by an option', async () => {
    for (const [line, said] of await answers(["grep -r '//' /", 'grep -r / /', 'grep -r -e x /', 'grep -rf list.txt /', 'rg --files /', 'rg -e x -e y /', `grep -r x src /`])) assert.match(said, /"permissionDecision":"deny"/, line)
  })

  it('are refused where the root folder stands behind a pattern that is written in one word with its option', async () => {
    for (const [line, said] of await answers(['grep -r -e/ /', 'grep -r --regexp=/ /', 'rg -e/ /'])) assert.match(said, /"permissionDecision":"deny"/, line)
  })

  it('go through where a pattern that is looked for is spelled like the folders above the keys', async () => {
    for (const [line, said] of await answers([`grep -rn '${HOME}/*' src`, `rg '${HOME}/*' src`, `grep -r --regexp '${HOME}/*' src`])) assert.equal(said, '', line)
  })

  // What a search looks for is judged as any word is, save for the root folder and the patterns that lead to it: naming a folder above the keys is not passed over.
  it('are refused where what a search looks for names a folder above the keys', async () => {
    const above = dirname(KEYS)
    for (const [line, said] of await answers([`grep -r ${above} src`, `rg ${above} src`])) assert.match(said, /"permissionDecision":"deny"/, line)
  })

  it('are refused where what a search looks for is itself a file of the keys', async () => {
    for (const [line, said] of await answers([`grep ${KEYS}/one.key`, `rg ${KEYS}/one.key src`])) assert.match(said, /"permissionDecision":"deny"/, line)
  })

  it('go through where an archive or a comparison only reads a folder of the harness', async () => {
    for (const [line, said] of await answers([`diff -r ${STATE} ${PROJECT}`, `xar -cf ${PROJECT}/o.xar ${STATE}`, `hdiutil create -srcfolder ${STATE} ${PROJECT}/o.dmg`])) assert.equal(said, '', line)
  })
})

describe('a filter or a replacement that is written from the root folder', () => {
  const FILTERS = [
    "rsync -a --exclude '/*' src/ dist/", "rsync -a --exclude='/*' src/ dist/", 'rsync -a --exclude / src/ dist/', "rsync -a --include '/src/***' --exclude '/*' . dist/", 'tar -cf out.tar --exclude / src',
    "rg -g '/*' x src", "rg --glob '/*' x src", "rg --iglob='/*' x src", "rg -g '/**' x src", "fd -E '/*' x src", 'rg x -r / src', "rg -o a --replace '/' src", 'rg --path-separator / x src',
    "grep -rn x --include='/*' src", 'grep -rn --exclude-dir / x src', "rsync -am --include='/*/' --include='*.ts' --exclude='*' src/ dist/",
  ]
  it('names no folder that is read', async () => {
    for (const [line, said] of await answers(FILTERS)) assert.doesNotMatch(said, /"permissionDecision":"deny"/, line)
  })

  it('leaves the folders of the same line read', async () => {
    const lines = [
      'rsync -a --exclude node_modules / out', 'rsync -a -- --exclude / out', 'tar -cf out.tar --exclude node_modules /', "rg -g '*.ts' x /", 'grep -rn --exclude-dir node_modules x /',
      'fd --search-path / x', 'fd -C / x', 'fd x src --an-option-not-known=/', `rsync -a --exclude ${KEYS}/a src/ dist/`,
    ]
    for (const [line, said] of await answers(lines)) assert.match(said, /"permissionDecision":"deny"/, line)
  })
})

describe('a program that reads folders, in a session that the store and the runtime are kept from', () => {
  const said = (command: string): string | null =>
    selfGuardReason({ tool_name: 'Bash', cwd: PROJECT, tool_input: { command } }, paths(STATE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })

  it('copies no program of the harness', () => {
    for (const line of ['diff -ur a/scrum b/scrum', 'diff -r src/bin/scrum out', 'diff -r other/bin/agency bin/agency', 'xar -cf o.xar out/scrum']) assert.equal(said(line), null, line)
  })

  it('where one that copies it is refused', () => {
    assert.notEqual(said('rsync -a src/bin/scrum out'), null)
  })
})
