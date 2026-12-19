import type { Run } from '../run.ts'

/**
 * A session writes in the `.git` it shares with the clone, and git there can be told to read another object where a commit stands: a replacement ref
 * (`refs/replace/<hash>`) and the file `info/grafts` do that for the tree, the parents and so the common ancestor of a commit named by its hash. The harness
 * compares a worktree with a commit GitHub named, so every git call it makes in a clone reads the objects as they are.
 */
const AS_THEY_ARE: Readonly<Record<string, string>> = { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' }

/** The git calls of `run` with the objects read as they are. Other programs go through as they are. */
export const realObjectsRun = (run: Run): Run => (command, args, timeoutMs, input, env) => run(command, args, timeoutMs, input, command === 'git' ? { ...env, ...AS_THEY_ARE } : env)
