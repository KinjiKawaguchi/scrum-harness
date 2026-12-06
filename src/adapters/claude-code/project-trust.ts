import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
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

/** The instruction files a session started in `project` reads: those of the folder and its parents, and the folder's rules. */
function instructionFilesOf(project: string): readonly string[] {
  const folders: string[] = []
  for (let folder = project; ; folder = dirname(folder)) {
    folders.push(folder)
    if (dirname(folder) === folder) break
  }
  const named = folders.flatMap((folder) => INSTRUCTION_FILES.map((name) => realFile(join(folder, name))).filter((path): path is string => path !== null))
  return [...named, ...rulesFiles(join(project, '.claude', 'rules'))]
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

function outsideImports(project: string): readonly string[] {
  const folder = realpathSync(project)
  return [...reachedFrom(instructionFilesOf(folder))].filter((path) => !isInside(path, folder)).sort()
}

type ProjectEntry = Record<string, unknown>

function approveImports(configDir: string | undefined, project: string): void {
  const file = join(configDir ?? homedir(), '.claude.json')
  if (!existsSync(file)) return
  const config = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, ProjectEntry> }
  const keys = [...new Set([project, realpathSync(project)])]
  const approved = Object.fromEntries(keys.map((key) => [key, { ...config.projects?.[key], hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true }]))
  const next = { ...config, projects: { ...config.projects, ...approved } }
  const temporary = `${file}.scrum-harness.tmp`
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: statSync(file).mode & 0o777 })
  renameSync(temporary, file)
}

export const claudeCodeProjectTrust = (): ProjectTrust => ({ outsideImports, approveImports })
