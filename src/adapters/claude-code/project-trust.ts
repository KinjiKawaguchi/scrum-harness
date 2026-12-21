import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { ProjectTrust } from '../../ports/project-trust.ts'

const MAX_DEPTH = 5
const INSTRUCTION_FILES = ['CLAUDE.md', 'CLAUDE.local.md', join('.claude', 'CLAUDE.md')]
const IMPORT = /(?:^|\s)@(\S+)/g

const isInside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)

function realFile(path: string): string | null {
  try {
    return statSync(path).isFile() ? realpathSync(path) : null
  } catch {
    return null
  }
}

/** The lines of a markdown file that are not inside a fenced block, with inline code removed: what an import can be written in. */
function proseLines(text: string): readonly string[] {
  let isFenced = false
  const lines: string[] = []
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) isFenced = !isFenced
    else if (!isFenced) lines.push(line.replace(/`[^`]*`/g, ''))
  }
  return lines
}

/** Every file that a file names after an `@` and that exists, as a real path. A word that is not a file is not an import. */
function importsOf(file: string): readonly string[] {
  const found: string[] = []
  for (const line of proseLines(readFileSync(file, 'utf8'))) {
    for (const match of line.matchAll(IMPORT)) {
      const word = (match[1] ?? '').replace(/[.,;:)\]]+$/, '')
      const target = word.startsWith('~/') ? join(homedir(), word.slice(2)) : resolve(dirname(file), word)
      const real = realFile(target)
      if (real !== null) found.push(real)
    }
  }
  return found
}

function rulesFiles(folder: string): readonly string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return rulesFiles(path)
    return entry.name.endsWith('.md') ? [path] : []
  })
}

/** The folder and its parents, nearest first. */
function foldersOf(project: string): readonly string[] {
  const folders: string[] = []
  for (let folder = project; ; folder = dirname(folder)) {
    folders.push(folder)
    if (dirname(folder) === folder) break
  }
  return folders
}

/** The rules files of the folder and of its parents (`.claude/rules`): Claude Code reads those of a parent too, and a parent's folder may be a link to rules kept elsewhere. */
const rulesOf = (project: string): readonly string[] => foldersOf(project).flatMap((folder) => rulesFiles(join(folder, '.claude', 'rules')))

/** The instruction files a session started in `project` reads: those of the folder and its parents, and the rules of the folder and of its parents. */
function instructionFilesOf(project: string): readonly string[] {
  const named = foldersOf(project).flatMap((folder) => INSTRUCTION_FILES.map((name) => realFile(join(folder, name))).filter((path): path is string => path !== null))
  return [...named, ...rulesOf(project)]
}

/** All files reached by imports from the start files, following imports of imports up to a depth. */
function reachedFrom(start: readonly string[]): ReadonlySet<string> {
  const reached = new Set<string>()
  let frontier = start
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth += 1) {
    frontier = frontier.flatMap(importsOf).filter((path) => !reached.has(path) && reached.add(path))
  }
  return reached
}

/**
 * The files outside `project` that its instruction files bring in: what they import, and the rules files that lie outside it (a parent's `.claude/rules` that is a
 * link to a folder elsewhere): Claude Code asks about those as it asks about an import.
 */
function outsideImports(project: string): readonly string[] {
  const folder = realpathSync(project)
  const rules = rulesOf(folder).flatMap((path) => realFile(path) ?? [])
  return [...new Set([...reachedFrom(instructionFilesOf(folder)), ...rules])].filter((path) => !isInside(path, folder)).sort()
}

type ProjectEntry = Record<string, unknown>

const WRITE_ATTEMPTS = 3

function realPathOf(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/**
 * Sets the approval in the login's `.claude.json`. A running session of the same login rewrites that file too, so the file is read, the change is made, and the
 * file is written through a temporary file and a rename only when nobody has written it since it was read; otherwise it is read again (three times at most, then an error).
 */
function approveImports(configDir: string | undefined, project: string): void {
  const file = join(configDir ?? homedir(), '.claude.json')
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    if (!existsSync(file)) return
    if (writeApproval(file, project)) return
  }
  throw new Error(`${file} kept changing while the approval was written`)
}

/**
 * The folder of the repository a worktree belongs to: its `.git` is a file that names the worktree's folder inside the repository's `.git`, which names the
 * repository's own `.git` by its `commondir`. Null for a folder that is not a linked worktree. Claude Code keeps what it was approved for a worktree under this
 * folder, since a worktree is part of the repository.
 */
export function repositoryOf(project: string): string | null {
  try {
    const gitFile = join(project, '.git')
    if (!statSync(gitFile).isFile()) return null
    const named = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitFile, 'utf8'))?.[1]?.trim()
    if (named === undefined) return null
    const worktreeGit = resolve(project, named)
    const common = readFileSync(join(worktreeGit, 'commondir'), 'utf8').trim()
    const gitDir = realpathSync(resolve(worktreeGit, common))
    return basename(gitDir) === '.git' ? dirname(gitDir) : null
  } catch {
    return null
  }
}

/** False when the file was written by someone else between the read and the rename, and nothing was written. */
function writeApproval(file: string, project: string): boolean {
  const before = statSync(file)
  const config = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, ProjectEntry> }
  const root = repositoryOf(project)
  const keys = [...new Set([project, realpathSync(project), ...(root === null ? [] : [root, realpathSync(root)])])]
  const approved = Object.fromEntries(keys.map((key) => [key, { ...config.projects?.[key], hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true }]))
  const next = { ...config, projects: { ...config.projects, ...approved } }
  const temporary = `${file}.scrum-harness.tmp`
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: before.mode & 0o777 })
  if (statSync(file).mtimeMs !== before.mtimeMs) return false
  renameSync(temporary, file)
  return true
}

export const claudeCodeProjectTrust = (): ProjectTrust => ({ outsideImports, approveImports, realPathOf })
