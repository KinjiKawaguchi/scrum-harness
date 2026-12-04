#!/usr/bin/env bash
# Keeps this repository in step with Agency's TeamView contract (agency-runtime/1).
#
#   scripts/agency-contract.sh check    fail when Agency's main differs from contract/agency.lock
#   scripts/agency-contract.sh update   copy Agency's bindings and shared sample, and rewrite contract/agency.lock
#
# Agency's generated TypeScript types (bindings/*.ts) are copied unchanged to src/agency-runtime/bindings/, and
# the shared sample (testdata/teamview.sample.json) to test/fixtures/agency/teamview.sample.json. The test data the
# harness checks its own readers against (the signature vectors, the hidden-character sample and the texts that hold a secret) is copied to
# test/fixtures/agency/ too. So is the passage of the ask_owner tool's description (crates/agency-node/src/mcp/tools.rs) that says how to write a decision
# explanation, which `scrum request` quotes: it is cut out of the Rust source between two phrases and written to explanation-points.txt, and the script stops if it cannot find it. The lock records the Agency commit and the hash of each. A test checks the copies against the lock without the network; `check`
# compares Agency's main against the lock. After an update, fix whatever no longer type-checks.
#
# Agency's sources come from the sibling repository named `agency` under the same owner as this one, through `gh`.
# AGENCY_CHECKOUT=<path> reads a local clone's origin/main instead.
set -euo pipefail

mode=${1:-check}
root=$(cd "$(dirname "$0")/.." && pwd)
lock="$root/contract/agency.lock"
fixture="$root/test/fixtures/agency/teamview.sample.json"
bindings_dir="$root/src/agency-runtime/bindings"
fixtures_dir="$root/test/fixtures/agency"
# Agency's test data that the harness reads, besides the TeamView sample. A name Agency does not have yet is left out of the copy and of the hash.
shared=(vectors.json label-hidden-chars.json secret-texts.json)
# The source of the ask_owner tool's description, and where the passage cut out of it is kept.
tools=crates/agency-node/src/mcp/tools.rs
points="$fixtures_dir/explanation-points.txt"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
src="$work/agency"
mkdir -p "$src"

if [ -n "${AGENCY_CHECKOUT:-}" ]; then
  git -C "$AGENCY_CHECKOUT" archive origin/main bindings testdata/teamview.sample.json "${shared[@]/#/testdata/}" "$tools" | tar -x -C "$src"
  commit=$(git -C "$AGENCY_CHECKOUT" rev-parse origin/main)
else
  owner=$(gh repo view --json owner --jq .owner.login)
  commit=$(gh api "repos/$owner/agency/commits/main" --jq .sha)
  gh api "repos/$owner/agency/tarball/$commit" > "$work/agency.tar.gz"
  # Only the members the copy needs are extracted. They are named as patterns after the archive, which both bsdtar (macOS) and GNU tar (Linux) read, GNU tar once it is told to
  # match wildcards; `--include` is bsdtar's alone.
  wildcards=()
  if tar --version 2>/dev/null | grep -q 'GNU tar'; then wildcards=(--wildcards); fi
  patterns=('*/bindings/*' '*/testdata/teamview.sample.json' "*/$tools")
  for f in "${shared[@]}"; do patterns+=("*/testdata/$f"); done
  tar -xzf "$work/agency.tar.gz" -C "$src" --strip-components=1 ${wildcards[@]+"${wildcards[@]}"} "${patterns[@]}"
fi

hash() { shasum -a 256 | cut -d' ' -f1; }
# The passage of the ask_owner description from "To let the person decide" to "naming it.": the seven points, and what is refused. What comes before it is about the
# tool, and what comes after it is about the node's own harness. It is a JSON string in the Rust source, so a backslash (an escape) is not accepted.
points_of() {
  local description
  description=$(grep -m1 'follow these seven points' "$src/$tools" | sed -E 's/^[^"]*"description": "//; s/",?$//')
  case "$description" in *\\*) echo "the ask_owner description holds an escape: teach scripts/agency-contract.sh to read it" >&2; return 1 ;; esac
  printf '%s\n' "$description" | sed -nE 's/^.*(To let the person decide.*naming it\.).*$/\1/p' | sed -E 's/ A team whose harness.*$//'
}
extracted=$(points_of)
case "$extracted" in "To let the person decide"*"naming it.") ;; *) echo "cannot find the seven points in the ask_owner description of $tools: teach scripts/agency-contract.sh where they are now" >&2; exit 1 ;; esac
bindings=$(cd "$src/bindings" && for f in $(LC_ALL=C ls *.ts); do printf '%s\n' "$f"; cat "$f"; done | hash)
sample=$(hash < "$src/testdata/teamview.sample.json")
testdata=$(cd "$src/testdata" && for f in $(printf '%s\n' "${shared[@]}" | LC_ALL=C sort); do printf '%s\n' "$f"; cat "$f"; done | hash)
guidance=$(printf '%s\n' "$extracted" | hash)
current=$(printf 'commit=%s\nbindings=%s\nfixture=%s\ntestdata=%s\nguidance=%s\n' "$commit" "$bindings" "$sample" "$testdata" "$guidance")

case "$mode" in
  update)
    cp "$src/testdata/teamview.sample.json" "$fixture"
    for f in "${shared[@]}"; do cp "$src/testdata/$f" "$fixtures_dir/$f"; done
    printf '%s\n' "$extracted" > "$points"
    rm -rf "$bindings_dir" && mkdir -p "$bindings_dir" && cp "$src"/bindings/*.ts "$bindings_dir/"
    printf '%s\n' "$current" > "$lock"
    echo "updated contract/agency.lock to ${commit:0:12}"
    ;;
  check)
    locked_bindings=$(sed -n 's/^bindings=//p' "$lock")
    locked_fixture=$(sed -n 's/^fixture=//p' "$lock")
    locked_testdata=$(sed -n 's/^testdata=//p' "$lock")
    locked_guidance=$(sed -n 's/^guidance=//p' "$lock")
    status=0
    [ "$bindings" = "$locked_bindings" ] || { echo "Agency's bindings changed since $(sed -n 's/^commit=//p' "$lock" | cut -c1-12): run scripts/agency-contract.sh update, then fix what no longer type-checks" >&2; status=1; }
    [ "$sample" = "$locked_fixture" ] || { echo "Agency's shared sample changed: run scripts/agency-contract.sh update" >&2; status=1; }
    [ "$testdata" = "$locked_testdata" ] || { echo "Agency's test data changed: run scripts/agency-contract.sh update" >&2; status=1; }
    [ "$guidance" = "$locked_guidance" ] || { echo "The ask_owner description's seven points changed: run scripts/agency-contract.sh update, then check that scrum request says the same" >&2; status=1; }
    [ $status -ne 0 ] || echo "in step with Agency ${commit:0:12}"
    exit $status
    ;;
  *)
    echo "usage: $0 check|update" >&2
    exit 2
    ;;
esac
