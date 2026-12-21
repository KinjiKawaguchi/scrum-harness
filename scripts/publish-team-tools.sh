#!/bin/sh
# Puts the programs that a team's operating-system user runs where that user can reach them, and renews them: the copies of node, gh and the product's programs
# the harness's user itself runs, and a copy of the harness's checkout (which U's hooks run). Run by the harness's user, never with sudo: the folder was made for it
# by scripts/setup-team-user.sh (--tools-dir), and nothing here writes outside it.
#
#   sh scripts/publish-team-tools.sh --tools-dir /opt/scrum-tools [--checkout DIR] [--tool NAME=PATH]... [--apply]
#
#   --tools-dir DIR    the folder setup-team-user.sh made (DIR/bin must be there)
#   --checkout DIR     the harness's checkout to copy (default: the one this script is in): bin, src and package.json go to DIR/checkouts/<its commit>, and
#                      DIR/scrum-harness points at it, so a call that starts while it is renewed finds the old copy or the new one whole; the three before it are kept
#   --tool NAME=PATH   a program to put in DIR/bin as NAME (PATH is an absolute path of a file; a link is followed, so the file is the program and not the link),
#                      for example node=/home/lead/.nvm/versions/node/v24/bin/node; one that did not change is left alone
#   --apply            without it, the script says what it would do and changes nothing
#
# Run it again after each update of the harness, of node, of gh or of the product's programs: it is the whole of the renewal, and asks for no sudo.
set -euf

tools_dir=''
checkout=''
tools=''
apply=0
while [ $# -gt 0 ]; do
  case "$1" in
    --tools-dir) tools_dir="${2:-}"; shift 2 ;;
    --checkout) checkout="${2:-}"; shift 2 ;;
    --tool) [ -n "${2:-}" ] || { echo "--tool takes NAME=PATH" >&2; exit 2; }; tools="$tools$2
"; shift 2 ;;
    --apply) apply=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

die() { echo "$*" >&2; exit 2; }
[ "$(id -u)" != 0 ] || die "run it as the harness's own user, not as root: the folder is that user's"
case "$tools_dir" in /*) ;; *) die "--tools-dir must be an absolute path" ;; esac
case "$tools_dir" in *[!A-Za-z0-9_./-]*) die "--tools-dir may hold only letters, digits and _ . / -" ;; esac
[ -d "$tools_dir/bin" ] && [ ! -L "$tools_dir" ] && [ -w "$tools_dir" ] || die "$tools_dir/bin is not there, or $tools_dir is not yours to write: make it with scripts/setup-team-user.sh --tools-dir"
[ -n "$checkout" ] || checkout="$(cd "$(dirname "$0")/.." && pwd -P)"
case "$checkout" in /*) ;; *) die "--checkout must be an absolute path" ;; esac
[ -x "$checkout/bin/scrum" ] && [ -d "$checkout/src" ] && [ -f "$checkout/package.json" ] || die "$checkout is not a checkout of the harness (bin/scrum, src, package.json)"

say() { if [ "$apply" = 1 ]; then "$@"; else printf '%s\n' "$*"; fi; }

# Each program: the file itself (a link is followed), copied beside its name and then renamed over it, so that a running copy keeps its file and no one sees half a file.
for entry in $tools; do
  name="${entry%%=*}"; source="${entry#*=}"
  printf '%s' "$name" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || die "$entry: the name may hold letters, digits and . _ - only"
  [ "$name" != "$entry" ] || die "$entry: --tool takes NAME=PATH"
  case "$source" in /*) ;; *) die "$entry: the path must be absolute" ;; esac
  [ -f "$source" ] || die "$entry: $source is not a file"
  target="$tools_dir/bin/$name"
  if [ -f "$target" ] && cmp -s "$source" "$target"; then echo "unchanged: $name"; continue; fi
  say cp -L "$source" "$tools_dir/bin/.$name.new"
  say chmod 755 "$tools_dir/bin/.$name.new"
  say mv -f "$tools_dir/bin/.$name.new" "$target"
  echo "published: $name"
done

# The checkout: a folder of its own for each commit, and a link to the one in use.
# Named for the commit and for the content of the files, so that the same files are the same folder and a folder that a call is running from is never replaced: other
# content, even of the same commit, is a folder of its own.
revision="$(git -C "$checkout" rev-parse --short=12 HEAD 2>/dev/null || echo nogit)"
content="$(cd "$checkout" && { find bin src package.json -type f | LC_ALL=C sort | while IFS= read -r file; do printf '%s\n' "$file"; cat "$file"; done; } | cksum | cut -d' ' -f1)"
stamp="$revision-$content"
case "$stamp" in *[!A-Za-z0-9-]*) die "the commit of $checkout is not a name I can use" ;; esac
copy="$tools_dir/checkouts/$stamp"
if [ -d "$copy" ]; then
  echo "unchanged: checkout $stamp"
else
  say rm -rf "$copy.new"
  say mkdir -p "$copy.new"
  say cp -R "$checkout/bin" "$checkout/src" "$checkout/package.json" "$copy.new"
  say chmod -R a+rX,go-w "$copy.new"
  say mv "$copy.new" "$copy"
  echo "published: checkout $stamp"
fi
# The link is made beside its name and renamed over it, in one step: a call that starts meanwhile finds the old copy or the new one.
say rm -f "$tools_dir/.scrum-harness.new"
say ln -s "checkouts/$stamp" "$tools_dir/.scrum-harness.new"
if [ "$apply" = 1 ]; then mv -Tf "$tools_dir/.scrum-harness.new" "$tools_dir/scrum-harness" 2>/dev/null || mv -fh "$tools_dir/.scrum-harness.new" "$tools_dir/scrum-harness"; else echo "mv -Tf $tools_dir/.scrum-harness.new $tools_dir/scrum-harness"; fi
# The three before the newest are kept, and the one in use always.
if [ "$apply" = 1 ]; then
  for old in $(ls -1t "$tools_dir/checkouts" | grep -Ev '\.new$' | grep -Fvx "$stamp" | tail -n +4); do rm -rf "$tools_dir/checkouts/$old"; done
fi
