import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeCodeProjectTrust } from '../src/adapters/claude-code/project-trust.ts'
import type { ProjectTrust } from '../src/ports/project-trust.ts'
import { parseTicket } from '../src/tickets/config.ts'
import { approveTrustedImports } from '../src/tickets/import-trust.ts'

const trustOf = (imports: readonly string[]): { trust: ProjectTrust; approved: string[] } => {
  const approved: string[] = []
  return { trust: { outsideImports: () => imports, approveImports: (configDir, project) => void approved.push(`${configDir}:${project}`) }, approved }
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
