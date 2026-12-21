import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeCodeProjectTrust, repositoryOf } from '../src/adapters/claude-code/project-trust.ts'
import type { Config } from '../src/config.ts'
import type { ProjectTrust } from '../src/ports/project-trust.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { approveTrustedImports, missingImportFolders } from '../src/tickets/import-trust.ts'
import { lintImportFolders } from '../src/tickets/rules.ts'

const trustOf = (imports: readonly string[]): { trust: ProjectTrust; approved: string[] } => {
  const approved: string[] = []
  return { trust: { outsideImports: () => imports, approveImports: (configDir, project) => void approved.push(`${configDir}:${project}`), realPathOf: (path) => path }, approved }
}

test('approves when every outside import lies under a trusted folder', () => {
  const { trust, approved } = trustOf(['/rules/git.md', '/rules/deep/style.md'])
  assert.equal(approveTrustedImports(trust, ['/rules'], '/wt/app-1', '/login'), 'approved')
  assert.deepEqual(approved, ['/login:/wt/app-1'])
})

test('asks when one import lies outside the trusted folders', () => {
  const { trust, approved } = trustOf(['/rules/git.md', '/secrets/key.md'])
  assert.equal(approveTrustedImports(trust, ['/rules'], '/wt/app-1', undefined), 'asks')
  assert.deepEqual(approved, [])
})

test('a folder whose name only starts like a trusted one is outside it', () => {
  const { trust } = trustOf(['/rules-extra/a.md'])
  assert.equal(approveTrustedImports(trust, ['/rules'], '/wt/app-1', undefined), 'asks')
})

test('nothing is approved when nothing is imported from outside', () => {
  const { trust, approved } = trustOf([])
  assert.equal(approveTrustedImports(trust, ['/rules'], '/wt/app-1', undefined), 'no-imports')
  assert.deepEqual(approved, [])
})

const scene = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'import-trust-')))
  const rules = join(root, 'rules')
  const project = join(root, 'wt', 'app-1')
  mkdirSync(rules, { recursive: true })
  mkdirSync(join(project, '.claude', 'rules'), { recursive: true })
  return { root, rules, project }
}

test('the adapter finds imports in CLAUDE.md, in rules, through other imports, and not in code or in words that are no file', () => {
  const { root, rules, project } = scene()
  writeFileSync(join(rules, 'a.md'), 'See @b.md for more.\n')
  writeFileSync(join(rules, 'b.md'), 'plain\n')
  writeFileSync(join(rules, 'c.md'), 'plain\n')
  writeFileSync(join(rules, 'code.md'), 'plain\n')
  writeFileSync(join(project, 'inside.md'), 'plain\n')
  writeFileSync(join(project, 'CLAUDE.md'), `@${join(rules, 'a.md')}\n@inside.md\nmail alice@example.com, @alice and @nothing.md\n\`\`\`\n@${join(rules, 'code.md')}\n\`\`\`\nuse \`@${join(rules, 'code.md')}\` inline\n`)
  writeFileSync(join(project, '.claude', 'rules', 'x.md'), `Also @${join(rules, 'c.md')}.\n`)
  const found = claudeCodeProjectTrust().outsideImports(project)
  assert.deepEqual(found, [join(rules, 'a.md'), join(rules, 'b.md'), join(rules, 'c.md')])
  assert.equal(root.length > 0, true)
})

test('an import through a symlink is reported by its real path', () => {
  const { root, rules, project } = scene()
  writeFileSync(join(rules, 'a.md'), 'plain\n')
  symlinkSync(join(rules, 'a.md'), join(project, 'link.md'))
  writeFileSync(join(project, 'CLAUDE.md'), '@link.md\n')
  assert.deepEqual(claudeCodeProjectTrust().outsideImports(project), [join(rules, 'a.md')])
  assert.equal(root.length > 0, true)
})

test('the rules of a parent folder that is a link to rules kept elsewhere are reported, and are approved under a trusted folder', () => {
  const { root, rules, project } = scene()
  writeFileSync(join(rules, 'git.md'), 'plain\n')
  writeFileSync(join(rules, 'style.md'), 'plain\n')
  const parent = join(root, 'wt')
  mkdirSync(join(parent, '.claude'), { recursive: true })
  symlinkSync(rules, join(parent, '.claude', 'rules'))
  const trust = claudeCodeProjectTrust()
  assert.deepEqual(trust.outsideImports(project), [join(rules, 'git.md'), join(rules, 'style.md')])
  assert.equal(approveTrustedImports(trust, [rules], project, join(root, 'no-login')), 'approved')
  assert.equal(approveTrustedImports(trust, [join(root, 'elsewhere')], project, undefined), 'asks')
})

test('the project\'s own rules files are no outside file, and a rules file linked from outside is', () => {
  const { root, rules, project } = scene()
  writeFileSync(join(project, '.claude', 'rules', 'own.md'), 'plain\n')
  assert.deepEqual(claudeCodeProjectTrust().outsideImports(project), [])
  writeFileSync(join(rules, 'shared.md'), 'plain\n')
  symlinkSync(join(rules, 'shared.md'), join(project, '.claude', 'rules', 'shared.md'))
  assert.deepEqual(claudeCodeProjectTrust().outsideImports(project), [join(rules, 'shared.md')])
  assert.equal(root.length > 0, true)
})

const git = (cwd: string, ...args: string[]): void => {
  const run = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
}

test('a linked worktree is part of the repository its .git names, and a plain folder is part of none', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'import-trust-repo-')))
  const repo = join(root, 'clone')
  const worktree = join(root, 'wt', 'app-1')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  mkdirSync(join(root, 'wt'))
  git(repo, 'worktree', 'add', '-q', '-b', 'ticket/app-1', worktree)
  assert.equal(repositoryOf(worktree), repo)
  assert.equal(repositoryOf(repo), null)
  assert.equal(repositoryOf(join(root, 'wt')), null)
  assert.equal(repositoryOf(join(root, 'gone')), null)
})

test('a worktree of a bare repository is part of no folder, so none is approved for it', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'import-trust-bare-')))
  const bare = join(root, 'store.git')
  const seed = join(root, 'seed')
  mkdirSync(seed)
  git(seed, 'init', '-q', '-b', 'main')
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'first')
  git(root, 'clone', '-q', '--bare', seed, bare)
  mkdirSync(join(root, 'wt'))
  git(bare, 'worktree', 'add', '-q', '-b', 'ticket/app-1', join(root, 'wt', 'app-1'), 'main')
  assert.equal(repositoryOf(join(root, 'wt', 'app-1')), null)
})

test('the approval of a worktree is recorded for the repository it belongs to too, since the product reads it there', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'import-trust-repo-')))
  const repo = join(root, 'clone')
  const worktree = join(root, 'wt', 'app-1')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  mkdirSync(join(root, 'wt'))
  git(repo, 'worktree', 'add', '-q', '-b', 'ticket/app-1', worktree)
  const login = join(root, 'login')
  mkdirSync(login)
  writeFileSync(join(login, '.claude.json'), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true, hasClaudeMdExternalIncludesApproved: false } } }))
  claudeCodeProjectTrust().approveImports(login, worktree)
  const after = JSON.parse(readFileSync(join(login, '.claude.json'), 'utf8')) as { projects: Record<string, Record<string, unknown>> }
  assert.deepEqual(after.projects[repo], { hasTrustDialogAccepted: true, hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true })
  assert.equal(after.projects[worktree]?.hasClaudeMdExternalIncludesApproved, true)
})

test('the adapter records the approval in the login, keeps the rest, and does nothing for a login without a configuration', () => {
  const { root, project } = scene()
  const login = join(root, 'login')
  mkdirSync(login)
  claudeCodeProjectTrust().approveImports(login, project)
  assert.throws(() => readFileSync(join(login, '.claude.json')))
  writeFileSync(join(login, '.claude.json'), JSON.stringify({ userID: 'u', projects: { [project]: { allowedTools: ['x'] }, '/other': { hasTrustDialogAccepted: true } } }))
  claudeCodeProjectTrust().approveImports(login, project)
  const after = JSON.parse(readFileSync(join(login, '.claude.json'), 'utf8')) as { userID: string; projects: Record<string, Record<string, unknown>> }
  assert.equal(after.userID, 'u')
  assert.deepEqual(after.projects[project], { allowedTools: ['x'], hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true })
  assert.deepEqual(after.projects['/other'], { hasTrustDialogAccepted: true })
})

const BASE = { worktrees: '/wt', repos: { app: '/clone' }, agent: 'AppWorker' }

test('trustedImports takes absolute folders, and not the root', () => {
  assert.deepEqual(parseTicket({ ...BASE, trustedImports: ['/rules', '~/rules'] })?.trustedImports, ['/rules', '~/rules'])
  assert.equal(parseTicket({ ...BASE, trustedImports: ['rules'] }), null)
  assert.equal(parseTicket({ ...BASE, trustedImports: ['/'] }), null)
  assert.equal(parseTicket({ ...BASE, trustedImports: '/rules' }), null)
  assert.equal(parseTicket(BASE)?.trustedImports, undefined)
})

test('a trusted folder written as a link trusts the real folder, and one that is not there trusts nothing', () => {
  const { root, rules } = scene()
  const link = join(root, 'rules-link')
  symlinkSync(rules, link)
  writeFileSync(join(rules, 'a.md'), 'plain\n')
  const trust = { ...claudeCodeProjectTrust(), outsideImports: () => [join(rules, 'a.md')], approveImports: () => undefined }
  assert.equal(approveTrustedImports(trust, [link], '/wt/app-1', undefined), 'approved')
  assert.equal(approveTrustedImports(trust, [join(root, 'gone')], '/wt/app-1', undefined), 'asks')
})

test('the folders of trustedImports that are not there are reported by M-TICKET-IMPORT-FOLDER', () => {
  const config = { launch: { ticket: { trustedImports: ['/here', '/gone', '~/rules'] } } } as unknown as Config
  const missing = missingImportFolders(config, (path) => path === '/here')
  assert.deepEqual(missing, ['/gone', '~/rules'])
  assert.deepEqual(lintImportFolders(missing).map((finding) => [finding.rule, finding.severity, finding.subject]), [['M-TICKET-IMPORT-FOLDER', 'low', '/gone'], ['M-TICKET-IMPORT-FOLDER', 'low', '~/rules']])
  assert.deepEqual(missingImportFolders({} as Config), [])
})

test('the approval keeps what a running session of the login wrote to the file before', () => {
  const { root, project } = scene()
  const login = join(root, 'login')
  mkdirSync(login)
  const file = join(login, '.claude.json')
  writeFileSync(file, JSON.stringify({ projects: {} }))
  const trust = claudeCodeProjectTrust()
  trust.approveImports(login, project)
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), written: 'by a running session' }))
  trust.approveImports(login, project)
  const after = JSON.parse(readFileSync(file, 'utf8')) as { written: string; projects: Record<string, unknown> }
  assert.equal(after.written, 'by a running session')
  assert.equal(Object.keys(after.projects).includes(project), true)
})
