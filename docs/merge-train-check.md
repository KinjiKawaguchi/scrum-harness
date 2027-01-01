# Asking `scrum pass check` before a lead train and before a merge

A lead train takes pull requests that a person handed over with a label. Whether a pull request may go on a train is a question with one answer at a time, and the answer changes: a person puts the `hold` label on, a head is pushed, a reader's verdict arrives. So whoever starts a train or merges asks `scrum pass check` twice: when it picks the pull requests, and again just before it merges each one.

## The call

```
scrum pass check <repo>#<number> [--label <handoff label>]
```

The handoff label is `merge-ready` unless `--label` gives another. The command reads the code host's state and prints one line. It changes nothing.

| Exit code | The line starts with | What to do |
|---|---|---|
| 0 | `ready:` | The pull request may go on a train, or be merged, at the head the line names. |
| 1 | `not ready:` | Leave it out of the train, or stop the merge. The line says why. |
| 2 | `not known:` | A read failed, or the call was wrong. Treat it as not ready, never as ready, and ask again later. |

Any other exit code, a crash, or a missing line is treated as not ready.

## Listing what may go on a train

```
scrum pass ready [--label <handoff label>] [--json]
```

The command asks the question of `scrum pass check` of every open pull request of `readerGate.repos` that carries the handoff label, and prints those that are ready: with `--json` one line `{"ready":[{"repo","number","head","labelledAt","title","url"}]}` ordered by repository and number (`head` is the whole sha, `labelledAt` the time the label was put on), without it one `ready: <repo>#<number> at <first 8 characters of the head>` line for each. It changes nothing. Exit code 0 means every read was answered, and the list may be empty; exit code 2 means a read failed, and nothing is listed. A list is the answer at the time it was made: a train asks `scrum pass check` again just before the merge of each pull request, as below.

## What "ready" means

The repository is one of `readerGate.repos`; the pull request is open, not a draft, and from a branch of the same repository; it carries the handoff label and not the label `hold` (labels are compared in any case); a go stands for its newest commit that is not a merge of main; and, when an issue it closes asks for a reader, the newest verdict of a reader that names the head or that commit is a PASS. The full rule is in the README under `scrum pass check`.

Two things it does not look at: the signature of a verdict, and the lead's own note. Whoever merges has to check those itself.

## Checking the signature of a PASS

A reader's key signs the PASS line on the reader's machine (`agency agent-key sign-verdict`), and `scrum pass post` posts it as it stands:

```
PASS (<reader>) at <40 characters of the head> sig:<base64>
```

A merge that no person starts counts only a PASS whose signature is checked. The merge machine checks the first line of the comment, the whole line and nothing after it:

```
agency agent-key verify-verdict --public-key <key> --org <org> --repo <owner>/<name> --pr <number> --head <40 characters> --line <line>
```

It exits 0 when that key signed a PASS for exactly that organization, repository, pull request and head, and 1 with the reason otherwise. Treat every other exit code as 1. Three things are left to the caller:

- The public key comes from a list on the merge machine that the lead writes, by the reader's name. Never take it from the pull request or from the verdict.
- The name in the line is not signed. Look the key up by the name the issue asks for, and refuse a line that gives another name.
- A later `FAIL` of the reader takes the PASS back and needs no signature. `scrum pass check` already looks at the order of the two, so ask both.

## Asking again just before the merge

The answer at the time of picking is stale by the time a train has run its checks. Just before the merge of each pull request:

1. Run `scrum pass check` again, with the same label.
2. Merge only on exit code 0. On 1 or 2, take the pull request off the train and leave it as it is.
3. Merge only the head the line names (`ready: <repo>#<number> at <first 8 characters of the head>`). The line gives 8 characters, and the code host takes the whole head: read the head of the pull request from the host (`gh pr view <number> --repo <repo> --json headRefOid --jq .headRefOid`), stop if it does not begin with the 8 characters of the line, and give the merge those 40 characters (`gh pr merge <number> --repo <repo> --squash --match-head-commit <40 characters>`). A push between the check and the merge is then refused by the code host and not merged.

The check and the merge are two calls, and a label put on in between can still be missed for the moment between them. Removing the handoff label is what a person does to stop a pull request for good; `hold` stops it from any train that asks.

## What a train that does not ask does

A train that never calls `scrum pass check` is not stopped by `hold`. The check is a question; the train has to ask it.
