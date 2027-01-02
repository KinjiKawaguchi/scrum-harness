#!/bin/sh
# Places the entry point of the harness's service account in folders that only root can write, and writes its fixed configuration there.
#
#   sudo sh place-service-entry.sh --commit <40 hex> --source <git repository> --node <program> --service-user <name> --session-user <name>
#     --service-home <folder> --state-root <folder> --path <folders, separated by `:`> [--branch main] [--root DIR] [--apply]
#
# Run by a person with sudo. Without --apply it writes nothing: it prints what it would do and what its checks find. Run a copy that only root can write,
# checked against the digest of the commit.
#
# What it makes:
#   /usr/local/libexec/scrum-harness/<commit>/   `bin`, `src` and `package.json` of that commit, which must be on the branch of the source, and a link `node`
#   /usr/local/libexec/scrum-harness/current     a link to the folder in use: to go back, point it at the folder of the commit before
#   /etc/scrum-harness/fixed.json                written from the arguments (src/service/fixed-config.ts says what it holds)
# A folder of a commit that is already there is left as it is. --root DIR puts all of it below DIR, for a try: the entry point reads only the usual places.
set -euf

PATH=/usr/bin:/bin:/usr/sbin:/sbin
LC_ALL=C
export PATH LC_ALL
unset TMPDIR CDPATH
umask 022

commit=''
source=''
node=''
service_user=''
session_user=''
service_home=''
state_root=''
search_path=''
branch='main'
root=''
apply=0
die() { echo "$*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --commit) commit="${2:-}"; shift 2 ;;
    --source) source="${2:-}"; shift 2 ;;
    --node) node="${2:-}"; shift 2 ;;
    --service-user) service_user="${2:-}"; shift 2 ;;
    --session-user) session_user="${2:-}"; shift 2 ;;
    --service-home) service_home="${2:-}"; shift 2 ;;
    --state-root) state_root="${2:-}"; shift 2 ;;
    --path) search_path="${2:-}"; shift 2 ;;
    --branch) branch="${2:-}"; shift 2 ;;
    --root) root="${2:-}"; shift 2 ;;
    --apply) apply=1; shift ;;
    *) die "unknown argument: $1" ;;
  esac
done

# The values of fixed.json, held to the rules of src/service/fixed-config.ts, and to nothing that JSON would have to escape.
is_account() {
  case "$1" in '' | root | [!a-z_]* | *[!a-z0-9_-]*) return 1 ;; esac
  [ "${#1}" -le 32 ]
}
is_plain_path() {
  case "$1" in /*) ;; *) return 1 ;; esac
  case "$1/" in */../* | *[\"\\]* | *[[:cntrl:]]*) return 1 ;; esac
  # The entry point reads a path with these taken out, and this script compares paths as they are written: with them the two would not agree on what is in what.
  case "$1" in *//* | */./* | */.) return 1 ;; esac
}
is_search_path() {
  case "$1" in '' | :* | *: | *::*) return 1 ;; esac
  old_ifs="$IFS"
  IFS=:
  set -- $1
  IFS="$old_ifs"
  for part in "$@"; do is_plain_path "$part" || return 1; done
}

case "$commit" in *[!0-9a-f]*) die "--commit must be the 40 hex digits of a commit" ;; esac
[ "${#commit}" -eq 40 ] || die "--commit must be the 40 hex digits of a commit"
[ -n "$source" ] || die "--source must name a git repository"
case "$branch" in '' | -* | *[!A-Za-z0-9_./-]*) die "--branch must be the name of a branch" ;; esac
is_account "$service_user" || die "--service-user must be the name of an account that is not root"
is_account "$session_user" || die "--session-user must be the name of an account that is not root"
[ "$service_user" != "$session_user" ] || die "the service account and the session account are the same"
is_plain_path "$node" || die "--node must be an absolute path"
is_plain_path "$service_home" || die "--service-home must be an absolute path"
is_plain_path "$state_root" || die "--state-root must be an absolute path"
is_inside() {
  # Through a variable: the sh of macOS does not match `/` when the expansion stands in the pattern itself.
  prefix="${2%/}"
  case "$1/" in "$prefix"/*) return 0 ;; esac
  return 1
}
if is_inside "$state_root" "$service_home" || is_inside "$service_home" "$state_root"; then die "--state-root and --service-home must be folders apart"; fi
is_search_path "$search_path" || die "--path must be absolute paths separated by \`:\`"
case "$root" in '' | /*) ;; *) die "--root must be an absolute path" ;; esac
root="${root%/}"
{ [ -f "$node" ] && [ -x "$node" ]; } || die "there is no program at $node"
fixed=$(printf '{"serviceUser":"%s","sessionUser":"%s","node":"%s","path":"%s","serviceHome":"%s","stateRoot":"%s"}' "$service_user" "$session_user" "$node" "$search_path" "$service_home" "$state_root")

# /usr/bin/git of macOS starts the git of whichever developer tools are selected, so the one of the Command Line Tools is named.
developer_dir=/Library/Developer/CommandLineTools
if [ "$(uname)" = Darwin ]; then git="$developer_dir/usr/bin/git"; else git=/usr/bin/git; fi
[ -x "$git" ] || die "there is no git at $git"

libexec="$root/usr/local/libexec"
programs="$libexec/scrum-harness"
etc="$root/etc"
# On macOS /etc is a link to private/etc.
[ "$etc" != /etc ] || [ "$(readlink /etc || true)" != private/etc ] || etc=/private/etc
settings="$etc/scrum-harness"
target="$programs/$commit"

# What root runs, now or when the entry point is called, is what root alone can change. Prints why another account could change what the path given leads to,
# and nothing when none can: every name on the way is looked at, through links, by the rules of src/service/ownership.ts.
trust_problem() {
  current=''
  rest="${1#/}"
  links=0
  while [ -n "$rest" ]; do
    name="${rest%%/*}"
    case "$rest" in */*) rest="${rest#*/}" ;; *) rest='' ;; esac
    case "$name" in
      '' | .) continue ;;
      ..) current="${current%/*}"; continue ;;
    esac
    next="$current/$name"
    [ -e "$next" ] || [ -L "$next" ] || { echo "$next does not exist"; return 0; }
    [ -n "$(find "$next" -prune -user 0)" ] || { echo "$next does not belong to root"; return 0; }
    if [ -L "$next" ]; then
      links=$((links + 1))
      [ "$links" -le 40 ] || { echo "$1 goes through too many links"; return 0; }
      to=$(readlink "$next")
      case "$to" in /*) current='' ;; esac
      rest="${to#/}${rest:+/$rest}"
      continue
    fi
    # A sticky folder may stand on the way: an account that writes there cannot remove or rename a name of root's.
    [ -n "$(find "$next" -prune ! -perm -020 ! -perm -002)" ] || [ -n "$(find "$next" -prune -type d -perm -1000)" ] || { echo "$next can be written by an account other than root"; return 0; }
    current="$next"
  done
  [ -n "$(find "${current:-/}" -prune -user 0 ! -perm -020 ! -perm -002)" ] || echo "${current:-/} can be written by an account other than root"
}

# Root writes below no folder that another account can change: it could put a link there, and root would write through it.
# Prints the first such folder on the way to the one given, or a name on the way that is not a folder, and nothing when there is none.
open_folder() {
  way="${1#/}"
  folder=''
  old_ifs="$IFS"
  IFS=/
  set -- $way
  IFS="$old_ifs"
  for name in '' "$@"; do
    folder="${folder%/}/$name"
    [ -e "$folder" ] || [ -L "$folder" ] || return 0
    [ -n "$(find "$folder" -prune -type d -user 0 ! -perm -020 ! -perm -002)" ] || { echo "$folder"; return 0; }
  done
}

if [ "$apply" -eq 0 ]; then
  echo "would place commit $commit of $source ($branch) in $target, with a link to $node"
  echo "would write $settings/fixed.json and point $programs/current at the commit"
  printf 'fixed.json: %s\n' "$fixed"
  for program in "$node" "$git"; do
    problem=$(trust_problem "$program")
    echo "$program: ${problem:-only root can change it}"
  done
  for way_to in "$programs" "$settings"; do
    found=$(open_folder "$way_to")
    if [ -z "$found" ]; then
      echo "folders on the way to $way_to: only root can change them"
    else
      echo "folders on the way to $way_to: as root it would place nothing, for another account than root can change $found, or it is not a folder"
    fi
  done
  exit 0
fi
is_root=0
[ "$(id -u)" -eq 0 ] && is_root=1
[ "$is_root" -eq 1 ] || [ -n "$root" ] || die "placing in the usual places needs root"
for program in "$node" "$git"; do
  problem=$(trust_problem "$program")
  [ -z "$problem" ] || die "nothing is placed: $problem"
done
if [ "$is_root" -eq 1 ]; then
  for way_to in "$programs" "$settings"; do
    found=$(open_folder "$way_to")
    [ -z "$found" ] || die "nothing is placed: another account than root can change $found, or it is not a folder"
  done
fi
if [ -d "$target" ] && [ "$(readlink "$target/node" || true)" != "$node" ]; then
  die "nothing is placed: the program of this commit is there with another node than $node"
fi
printf 'fixed.json: %s\n' "$fixed"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The git of this run gets these variables alone, and reads no configuration of a person, which another account may be able to write.
run_git() {
  env -i PATH="$PATH" HOME="$work" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 DEVELOPER_DIR="$developer_dir" "$git" "$@"
}

# An access list of macOS can let another account write what the mode does not, so what is made here has none.
drop_access_lists() {
  [ "$(uname)" != Darwin ] || chmod -N "$@"
}
made_libexec=0
[ -d "$libexec" ] || made_libexec=1
mkdir -p "$programs" "$settings"
[ "$made_libexec" -eq 0 ] || drop_access_lists "$libexec"
drop_access_lists "$programs" "$settings"
if [ ! -d "$target" ]; then
  run_git init -q --bare "$work/repo"
  run_git -C "$work/repo" fetch -q "$source" "refs/heads/$branch"
  run_git -C "$work/repo" merge-base --is-ancestor "$commit" FETCH_HEAD || die "commit $commit is not on $branch of $source"
  run_git -C "$work/repo" archive --format=tar -o "$work/program.tar" "$commit" bin src package.json
  rm -rf "$target.new"
  mkdir "$target.new"
  tar -xf "$work/program.tar" -C "$target.new"
  [ "$is_root" -eq 0 ] || chown -R 0:0 "$target.new"
  chmod -R u=rwX,go=rX "$target.new"
  [ "$(uname)" != Darwin ] || chmod -R -N "$target.new"
  # Made last: the commands above would go through the link to node.
  ln -s "$node" "$target.new/node"
  mv "$target.new" "$target"
fi
printf '%s\n' "$fixed" >"$settings/fixed.json.new"
chmod 644 "$settings/fixed.json.new"
drop_access_lists "$settings/fixed.json.new"
mv "$settings/fixed.json.new" "$settings/fixed.json"
ln -sfn "$commit" "$programs/current"
echo "placed commit $commit in $target"
echo "check it as the session account: sudo -u $service_user $programs/current/bin/scrum-service check"
