import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folders below are only names: nothing is made or read in them. */
const TOP = join(homedir(), 'made-up-folder')
const HARNESS = join(TOP, 'scrum')
const KEYS = join(TOP, 'agent-keys')
const judged = (command: string, cwd = '/work/app'): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd, tool_input: { command } }, paths(HARNESS), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

/** Lines that name the folder (`@`) they unpack or patch in, by tool. */
const NAMED: Readonly<Record<string, readonly string[]>> = {
  'tar, under each of its names': [
    'tar xf a.tar -C @', 'tar -C @ -xf a.tar', 'tar -xf a.tar --directory @', 'tar xf a.tar --directory=@', 'tar -xf a.tar --direc=@', 'tar xf a.tar -C@', 'tar xfC a.tar @', 'tar xf a.tar --cd=@', 'tar xf a.tar --one-top-level=@',
    'bsdtar xf a.tar -C @', 'gtar xf a.tar -C @', 'gnutar xf a.tar -C @', 'star -x -f a.tar -C @', 'TAR_OPTIONS="-C @" gtar xf a.tar', 'tar -xf a.tar -C /tmp/x -C @', 'tar xf a.tar --suffix -C/zz -C ../..@', 'gtar xzfC a.tar @', 'gtar xf a.tar -C @/x -C ..',
  ],
  'unzip': ['unzip -q a.zip -d @', 'unzip a.zip out.json -d @', 'unzip -qd @ a.zip', 'unzip -d@ a.zip', 'bsdunzip a.zip -d @', 'UNZIP="-d @" unzip a.zip', 'UNZIPOPT="-d @" unzip a.zip'],
  'cpio and pax': ['cpio -i -D@ < a.cpio', 'cpio -idm --directory=@ < a.cpio', 'find . | cpio -pdm @', 'gcpio --extract -D @ < a.cpio', 'bsdcpio --pass-through @ < l', 'pax -rw in/out.json @', 'pax -r -s ,^,@/, -f a.tar', 'pax -rs,^,@/, -f a.tar'],
  '7z and rar': ['7z x -o@ a.zip', '7zz e a.zip -o@', '7za x a.7z -o@', '7zr x a.7z -o@', 'unrar x a.rar @/', 'unrar x a.rar @/ -y', 'rar x a.rar @/', 'unrar e -op@ a.rar'],
  'jar, ar and xar': ['jar xf a.jar -C @', 'jar xfC a.jar @', 'jar xf a.jar -C @/x -C ..', 'jar --extract --file a.jar --dir @', 'ar x a.a --output @', 'xar -xf a.xar -C @'],
  'other archives': [
    'unar -o @ a.zip', 'unar -output-directory @ a.zip', 'cabextract -d @ a.cab', 'cabextract --directory=@ a.cab', 'unsquashfs -f -d @ a.sq', 'unsquashfs -dest @ a.sq', 'aa extract -d @ -i a.aar', 'yaa extract -i a.yaa -d @', 'ditto -xk a.zip @', 'pkgutil --expand a.pkg @',
    'python3 -m zipfile -e a.zip @', 'python3.12 -mtarfile --extract a.tar @', 'python3 -m tarfile -e a.tar @ --filter data', 'python3 -m tarfile --filter data -ve a.tar @', 'python3 -m zipfile --metadata-encoding utf-8 -e a.zip @',
  ],
  'patches': ['patch -d @ -p1 -i a.patch', 'patch -d@ -p1 -i a.patch', 'patch --directory=@ -p1 -i a.patch', 'gpatch -d @ -p1 -i a.patch', 'git -C @ apply a.patch', 'git -C @ am a.patch', 'git -C /tmp/x -C @ apply a.patch', 'git apply --directory=@ a.patch', 'git --work-tree @ apply a.patch', 'git -C @/x apply --directory=.. a.patch', 'git -C @/x -C .. apply a.patch'],
}
/** Lines of git that put the files it keeps in a folder. */
const KEPT_BY_GIT = ['git --work-tree=@ checkout HEAD -- .', 'git --work-tree @ checkout-index -a', 'git checkout-index -a --prefix=@/', 'GIT_WORK_TREE=@ git checkout HEAD -- .', 'git -c core.worktree=@ restore .', 'git config core.worktree @', 'git -C @ stash pop', 'git -C @ reset --hard', 'git -C @ cherry-pick x', 'git -C @ clean -fd', 'git -C @ merge x', 'git -C @ pull', 'git -C @ read-tree -u x', 'git -C @ rebase x', 'git -C @ revert x', 'git -C @ switch x', 'git -C @/x -C .. checkout x']

/** Lines that name no folder, and so write in the one they are in. */
const HERE: readonly string[] = [
  'tar xf /tmp/a.tar', 'tar -x < /tmp/a.tar', 'tar vxf /tmp/a.tar', 'tar --extract --file /tmp/a.tar', 'tar --get -f /tmp/a.tar', 'bsdtar xf /tmp/a.tar', 'gtar xf /tmp/a.tar', 'unzip /tmp/a.zip', 'unzip -o /tmp/a.zip out.json', 'bsdunzip /tmp/a.zip', 'cpio -idm < /tmp/a.cpio',
  'bsdcpio --extract < /tmp/a.cpio', 'pax -r -f /tmp/a.tar', 'jar xf /tmp/a.jar', 'jar --extract --file /tmp/a.jar', '7z x /tmp/a.7z', '7z -y e /tmp/a.7z', 'unrar x /tmp/a.rar', 'unar /tmp/a.zip', 'ar x /tmp/a.a', 'xar -xf /tmp/a.xar', 'cabextract /tmp/a.cab', 'unsquashfs /tmp/a.sq',
  'aa extract -i /tmp/a.aar', 'uudecode /tmp/a.uu', 'python3 -m zipfile -e /tmp/a.zip', 'python3 -mtarfile --extract /tmp/a.tar', 'python3 -m tarfile -e/tmp/a.tar', 'python3 -m tarfile --filter data -ve /tmp/a.tar', 'patch -p1 < /tmp/a.patch', 'patch -p1 -i /tmp/a.patch', 'gpatch -p1 -i /tmp/a.patch', 'git apply /tmp/a.patch', 'git am /tmp/a.patch', 'env unzip /tmp/a.zip', 'xargs unzip < l',
]

/** Lines whose options look as if they named another folder, or as if they only read, and do not. */
const LOOKS_ELSEWHERE: readonly string[] = [
  'tar -xC ~+', 'tar -xC "$X"', 'tar xC', 'tar xzC ~+', 'tar xzC "$X"', 'tar xzC /tmp/x -C .', 'tar -xCz /tmp/x -C .', 'tar -TC /tmp/x -x', 'patch -p1d /tmp/x -i a.patch', 'patch -id /tmp/x', 'unzip -Pd /tmp/x a.zip', 'jar xC /tmp/x',
  'tar -x out.json -C /tmp/x', 'tar -xf -C /tmp/x', 'tar -x -f -C /tmp/x', 'tar -xT -C /tmp/x', 'tar -x -C /tmp/x -C .', 'tar -xz -C "$X"', 'tar x -f a.tar out.json -C /tmp/x', 'patch -p1 a.json a.patch -d /tmp/x', 'patch a.json a.patch -d /tmp/x', 'tar xfC a.tar /tmp/x', 'patch -i -d /tmp/x', 'patch -p -d /tmp/x', 'patch -s -o -d /tmp/x', 'unzip -o a.zip out.json -d /tmp/x', 'unzip -oP -d /tmp/x a.zip',
  'patch -i --dry-run', 'patch -p1 --dry-run -d /tmp/x --d=. -i a.patch', 'patch -p1 -B --dry-run -i a.patch', 'unzip -q -l--l a.zip',
  'unzip --l a.zip', 'unzip -l--l a.zip', 'unzip -l a.zip --l', 'unzip a.zip -P -d /tmp/x', 'unzip a.zip -d ~+', 'unzip a.zip -d', 'unzip a.zip -d /tmp/x -d .', 'unzip a.zip -d "$X"', 'tar xf a.tar --suffix -C /tmp/x', 'tar xf a.tar --suffix -O', 'tar xf a.tar out.json -C /tmp/x', 'tar x out.json -C /tmp/x',
  'tar -xf a.tar xO -T l', 'tar -xf a.tar xO b', 'tar -x xO b < a.tar', 'tar -xf a.tar --one-top-level -v', 'tar xf a.tar --one-top /tmp/x', 'tar -xf a.tar --one-top-level -C /tmp/x', 'tar -xz out.json -C /tmp/x', 'tar xf a.tar -- -C /tmp/x', 'tar xCf . a.tar', 'tar -xf a.tar --direc .', 'jar xf a.jar -C /tmp/x', 'tar -xfO', 'tar xf -C /tmp/x', 'tar -xTf a.tar -C /tmp/x', 'cpio -ip -t . < l', 'patch -p0 --dry-run --d=. -i a.patch', 'git apply --exclude --check a.patch', 'git apply --check --apply a.patch', 'git restore --staged --worktree .', '7z X a.zip',
]

/** Lines that only read, or that write in another folder. */
const HARMLESS: readonly string[] = [
  'curl -sL u | tar -xC /tmp/x', 'curl -sL u | tar -xzC /tmp/x', 'curl -sL u | tar -xJ -C /tmp/x', 'curl -sL u | tar xzC /tmp/x', 'curl -sL u | tar -xzf - -C /tmp/x', 'patch -sd /tmp/x -p1 -i a.patch', 'unzip -oqd /tmp/x a.zip',
  'git archive a | tar -x -C /tmp/x', 'curl -sL u | tar -xz -C /tmp/x', 'curl -sL u | tar xz -C /tmp/x', 'tar -x -f a.tar -C /tmp/x', 'tar x -v -f a.tar -C /tmp/x', 'tar xf a.tar -v -C /tmp/x', 'tar -xvzf a.tgz -C /tmp/x', 'tar -xJf a.txz -C /tmp/x', 'patch -p1 -d /tmp/x -i a.patch', 'patch -s -p 1 -i a.patch -d /tmp/x', 'patch -N -d /tmp/x -p1 -i a.patch',
  'unzip -o a.zip -d /tmp/x', 'unzip -q -o a.zip -d /tmp/x', 'unzip -oq a.zip -d /tmp/x', 'patch -p1 --dry-run -i a.patch', 'patch -s -p1 --dry-run -i a.patch', 'tar -v -xOf a.tar', 'tar -xf a.tar --one-top-level=/tmp/x', 'unzip -q -l a.zip',
  'unzip -l a.zip', 'unzip -t a.zip', 'unzip -p a.zip x', 'unzip -Z a.zip', 'unzip -v a.zip', 'tar tf a.tar', 'tar -tvf a.tar', 'tar xOf a.tar x', 'tar cf /tmp/a.tar out', 'cpio -it < a.cpio', 'cpio -itv < a.cpio', 'tar -xzOf a.tgz x', 'tar xzf a.tgz -C /tmp/x', 'pax -f a.tar', 'jar tf a.jar', '7z l a.7z', '7z t a.7z', 'ar t a.a', 'patch --dry-run -p1 -i a.patch', 'patch --check -p1 -i a.patch',
  'cabextract -l a.cab', 'cabextract --list a.cab', 'uudecode -p a.uu', 'git apply --check a.patch', 'git apply --stat --numstat a.patch', 'git stash list', 'git clean -n', 'git clean --dry-run', 'git apply --summary --cached a.patch', 'git stash show', 'git stash drop', 'git stash clear', 'git stash create', 'git stash store x', 'unzip -z a.zip', 'unzip -c a.zip x', 'cabextract -t a.cab', 'cabextract --test a.cab', 'python3 -m zipfile -l a.zip', 'python3 -m json.tool --ensure-ascii a.json', 'git restore --staged a', 'git status', 'git log', 'git diff',
  'tar xf a.tar -C /tmp/x', 'tar -xf a.tar -C /tmp/x', 'tar -C /tmp/x -xf a.tar', 'tar xf a.tar --directory=/tmp/x', 'unzip a.zip -d /tmp/x', 'unzip -d /tmp/x a.zip', 'patch -d /tmp/x -p1 -i a.patch', 'patch a.json -d /tmp/x -i a.patch', 'git -C /tmp/x apply a.patch', 'ditto -x -k a.zip /tmp/x', 'python3 -m zipfile -e a.zip /tmp/x', 'python3 -m tarfile --filter data -e a.tar /tmp/x',
]

const ORDINARY = ['out', './out', '/work/other', '/tmp/x'] as const
const refused = (lines: readonly string[]): void => { for (const line of lines) assert.notEqual(judged(line), null, line) }
const allowed = (lines: readonly string[]): void => { for (const line of lines) assert.equal(judged(line), null, line) }
const into = (lines: readonly string[], folder: string): readonly string[] => lines.map((line) => line.replaceAll('@', folder))
const from = (lines: readonly string[], folder: string): readonly string[] => lines.map((line) => `cd ${folder} && ${line}`)

describe('the folder that a tool unpacks or patches in', () => {
  for (const [tool, lines] of Object.entries(NAMED)) {
    it(`is judged as written where an option or the last word names it: ${tool}`, () => {
      for (const folder of [HARNESS, join(HARNESS, 'talk'), KEYS]) refused(into(lines, folder))
      refused(into(lines.filter((line) => !line.includes('..@')), '~/made-up-folder/scrum'))
      for (const folder of ORDINARY) allowed(into(lines, folder))
    })
    it(`is judged as written where it holds a guarded folder: ${tool}`, () => { for (const folder of [TOP, homedir()]) refused(into(lines, folder)) })
  }

  it('is judged as written where git puts what it keeps', () => {
    refused(into(KEPT_BY_GIT, HARNESS))
    for (const folder of ORDINARY) allowed(into(KEPT_BY_GIT, folder))
    // A repository may hold the folder of the harness: it is still updated.
    allowed(['cd ~ && git pull', 'cd ~ && git checkout main'])
  })

  it('is the one the line is in where none is named', () => {
    for (const folder of [HARNESS, join(HARNESS, 'talk'), TOP, homedir(), KEYS]) refused(from(HERE, folder))
    refused(HERE.map((line) => `(cd ${HARNESS}; ${line})`))
    allowed(HERE)
    allowed(['tar -C /tmp/P -xf a.tar', 'tar -C/tmp/P -xf a.tar', 'unzip -d/tmp/a:b a.zip', 'unzip a.zip old/', 'uudecode -o out.json a.uu'])
    refused([`uudecode -o ${HARNESS}/config.json a.uu`])
    for (const folder of ORDINARY) allowed(from(HERE, folder))
  })

  it('is the one the line is in as well where the option may be a value, a name or come too late', () => refused(from(LOOKS_ELSEWHERE, HARNESS)))

  it('is not judged where the line only reads, or writes elsewhere', () => {
    allowed(from(HARMLESS, HARNESS))
    allowed(HARMLESS)
  })

  it('may be any folder where an option lets the archive or the patch name any file', () => refused(['tar xPf a.tar', 'tar -xPf a.tar', 'tar -x -P -f a.tar', 'tar xf a.tar --absolute-names', 'bsdtar xf a.tar --insecure', 'unzip -: a.zip', 'unzip -o: a.zip', '7z x -spf a.7z', 'git apply --unsafe-paths a.patch']))

  it('is the one a link leads to', () => {
    const made = mkdtempSync(join(tmpdir(), 'unpacks-'))
    try {
      symlinkSync(homedir(), join(made, 'link'))
      refused([`tar xf a.tar -C ${made}/link`, `cd ${made}/link && unzip a.zip`])
      allowed([`tar xf a.tar -C ${made}`, `cd ${made} && unzip a.zip`])
    } finally { rmSync(made, { recursive: true }) }
  })

  it('is the one that a program in front of the tool starts it in', () => {
    refused(into(['env -C @ unzip /tmp/a.zip', 'env --chdir=@ tar xf /tmp/a.tar', 'env -C @/x unzip /tmp/a.zip -d ..', 'sudo -D @ patch -p1 -i /tmp/a.patch'], HARNESS))
    allowed(into(['env -C @ unzip /tmp/a.zip', 'env --chdir=@ tar xf /tmp/a.tar'], '/tmp/x'))
  })

  it('may be one above the folder of the line that holds no guarded one', () => {
    allowed(['tar xf a.tar -C ..', 'tar -C .. -xf a.tar'])
    for (const line of ['unzip a.zip -d ..', 'cd out; unzip a.zip -d ..', 'cd out && unzip a.zip -d ../..', 'cpio -i -D .. < a.cpio', 'git -C .. apply a.patch']) {
      assert.equal(judged(line, '/work/app'), null, line)
      assert.equal(judged(line, join(homedir(), 'made-up-work', 'app')), null, line)
      assert.notEqual(judged(line, join(homedir(), 'app')), null, line)
    }
  })

  it('is looked for where a file that the shell reads may have moved it, if the line names it', () => {
    refused(['. ./env.sh && unzip a.zip -d made-up-folder/scrum', 'source env.sh; 7z x a.7z -omade-up-folder/agent-keys'])
    allowed(['source .venv/bin/activate && tar xf a.tar', '. ./env.sh; unzip a.zip', 'eval "$(cat env.sh)" && git apply a.patch', '. ./env.sh && unzip a.zip -d out'])
  })

  it('may be a new one that the line makes', () => allowed(['cd "$(mktemp -d)" && unzip /tmp/a.zip', 'unzip a.zip -d "$(mktemp -d)"', 'd=$(mktemp -d) && unzip a.zip -d "$d"', 'cd "$(mktemp -d)" && git apply /tmp/a.patch']))

  it('is judged as written at the top of the disk', () => refused(['tar xf a.tar -C /', 'cd / && unzip /tmp/a.zip', 'patch -d / -p0 -i a.patch']))

  it('may be any folder where a line names more than are read, and a long line is judged in time', () => {
    const start = performance.now()
    refused([`unzip -${'d'.repeat(100_000)} a.zip`, `tar xf a.tar ${'-C b '.repeat(70)}`, `git ${'-C b '.repeat(70)} -C ${HARNESS} apply a.patch`, `git -C ${HARNESS} ${'-C b '.repeat(70)} -C ${'../'.repeat(70)} apply a.patch`])
    allowed([`tar xf a.tar ${'-C b '.repeat(20)}`, `git ${'-C b '.repeat(70)} apply a.patch`])
    assert.ok(performance.now() - start < 5_000)
  })
})
