#!/bin/sh
# Places the entry point of the harness's service account in folders that only root can write, and writes its fixed configuration there.
#
#   sudo sh place-service-entry.sh --commit <40 hex> --source <git repository> --node <program> --service-user <name> --session-user <name>
#     --service-home <folder> --state-root <folder> --path <folders, separated by `:`> [--view-root <folder> --view-group <group>]
#     [--branch main] [--root DIR] [--apply]
#
# Run by a person with sudo. Without --apply it writes nothing: it prints what it would do and what its checks find. Run a copy that only root can write,
# checked against the digest of the commit.
#
# What it makes:
#   /usr/local/libexec/scrum-harness/<commit>/   `bin`, `src` and `package.json` of that commit, which must be on the branch of the source, and a link `node`
#   /usr/local/libexec/scrum-harness/current     a link to the folder in use: to go back, place the commit before again with this script, which puts the
#                                                configuration and the copies in step with it
#   /etc/scrum-harness/fixed.json                written from the arguments (src/service/fixed-config.ts says what it holds)
#   <commit>/cache/                              node's compile cache of the program, for the session account to read
#   <view-root>/                                 with --view-root: the folder of the copies, which the service account writes and the group reads. The group is to
#                                                be there with the two accounts in it: this script makes none
# A folder of a commit that is already there is left as it is, but for a cache that it lacks. --root DIR puts all of it below DIR, for a try: the entry point
# reads only the usual places.
#
# Where the copies are switched on (/etc/scrum-harness/view.json, which this script does not write), the marker is to name the folders given and a team is to be
# there; the new program then writes the copy of each team before `current` points at it, right after, and once more when the runtime server of the program before
# has ended.
#
# Until `current` points at the commit, a run that ends in any way puts fixed.json back as it was. What it was is kept beside it as
# fixed.json.before-<commit of `current`>, so that a run that was cut off with no chance to do so leaves the next one what to go back to.
#
# Without the cache the session account's calls are slower and judged the same, so a cache that cannot be made stops nothing. The run ends with 1, after all the
# rest is placed, when what was made for the cache is not what node makes: a link, a second name of a file, a pipe, or a name of another shape.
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
view_root=''
view_group=''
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
    --view-root) view_root="${2:-}"; shift 2 ;;
    --view-group) view_group="${2:-}"; shift 2 ;;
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
# `nobody` makes the compile cache, and is to be neither of the two.
[ "$service_user" != nobody ] || die "--service-user cannot be nobody"
[ "$session_user" != nobody ] || die "--session-user cannot be nobody"
is_plain_path "$node" || die "--node must be an absolute path"
is_plain_path "$service_home" || die "--service-home must be an absolute path"
is_plain_path "$state_root" || die "--state-root must be an absolute path"
is_inside() {
  # Without case, so that two names of one folder on a file system that does not tell cases apart are not taken for two folders.
  inner=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  # Through a variable: the sh of macOS does not match `/` when the expansion stands in the pattern itself.
  prefix=$(printf '%s' "${2%/}" | tr '[:upper:]' '[:lower:]')
  case "$inner/" in "$prefix"/*) return 0 ;; esac
  return 1
}
if is_inside "$state_root" "$service_home" || is_inside "$service_home" "$state_root"; then die "--state-root and --service-home must be folders apart"; fi
if [ -n "$view_root$view_group" ]; then
  is_plain_path "$view_root" || die "--view-root must be an absolute path, and goes with --view-group"
  is_account "$view_group" || die "--view-group must be the name of a group, and goes with --view-root"
  for other in "$state_root" "$service_home"; do
    if is_inside "$view_root" "$other" || is_inside "$other" "$view_root"; then die "--view-root must be a folder apart from --state-root and --service-home"; fi
  done
fi
is_search_path "$search_path" || die "--path must be absolute paths separated by \`:\`"
case "$root" in '' | /*) ;; *) die "--root must be an absolute path" ;; esac
root="${root%/}"
{ [ -f "$node" ] && [ -x "$node" ]; } || die "there is no program at $node"
fixed=$(printf '{"serviceUser":"%s","sessionUser":"%s","node":"%s","path":"%s","serviceHome":"%s","stateRoot":"%s"' "$service_user" "$session_user" "$node" "$search_path" "$service_home" "$state_root")
[ -z "$view_root" ] || fixed="$fixed$(printf ',"viewRoot":"%s","viewGroup":"%s"' "$view_root" "$view_group")"
fixed="$fixed}"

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

is_root=0
[ "$(id -u)" -eq 0 ] && is_root=1

# The entry point and the harness read this file in the usual place alone, so a try below --root has no copies switched on.
switched_on=0
[ -n "$root" ] || { [ ! -e "$settings/view.json" ] && [ ! -L "$settings/view.json" ]; } || switched_on=1
[ "$switched_on" -eq 0 ] || [ -n "$view_root" ] || die "the copies are switched on on this machine: give --view-root and --view-group"

# Why the folder of the copies cannot be what it is to be, or nothing. A try without root can give no folder an owner, and asks for none.
view_problem() {
  for user in "$service_user" "$session_user"; do
    id -Gn "$user" 2>/dev/null | tr ' ' '\n' | grep -qxF "$view_group" ||
      { echo "$user is not in the group $view_group: make the group, with the two accounts alone in it, first"; return 0; }
  done
  folder="$root$view_root"
  [ -e "$folder" ] || [ -L "$folder" ] || return 0
  owned=''
  [ "$is_root" -eq 0 ] || owned="-user $service_user -group $view_group"
  [ -n "$(find "$folder" -prune -type d -perm 2750 $owned)" ] || echo "$folder is there and is not a folder of $service_user and the group $view_group with mode 2750"
}

if [ "$apply" -eq 0 ]; then
  echo "would place commit $commit of $source ($branch) in $target, with a link to $node"
  echo "would write $settings/fixed.json and point $programs/current at the commit"
  echo "would make the compile cache as nobody and place it in $target/cache for $session_user"
  printf 'fixed.json: %s\n' "$fixed"
  for program in "$node" "$git"; do
    problem=$(trust_problem "$program")
    echo "$program: ${problem:-only root can change it}"
  done
  for way_to in "$programs" "$settings" ${view_root:+"$(dirname "$root$view_root")"}; do
    found=$(open_folder "$way_to")
    if [ -z "$found" ]; then
      echo "folders on the way to $way_to: only root can change them"
    else
      echo "folders on the way to $way_to: as root it would place nothing, for another account than root can change $found, or it is not a folder"
    fi
  done
  if [ -n "$view_root" ]; then
    echo "would make $root$view_root for $service_user and the group $view_group"
    problem=$(view_problem)
    [ -z "$problem" ] || echo "as it is, nothing would be placed: $problem"
  fi
  [ "$switched_on" -eq 0 ] || echo "the copies are switched on: would write the copy of each team with the new program before and after current points at it"
  exit 0
fi
[ "$is_root" -eq 1 ] || [ -n "$root" ] || die "placing in the usual places needs root"
for program in "$node" "$git"; do
  problem=$(trust_problem "$program")
  [ -z "$problem" ] || die "nothing is placed: $problem"
done
if [ "$is_root" -eq 1 ]; then
  for way_to in "$programs" "$settings" ${view_root:+"$(dirname "$root$view_root")"}; do
    found=$(open_folder "$way_to")
    [ -z "$found" ] || die "nothing is placed: another account than root can change $found, or it is not a folder"
  done
fi
if [ -n "$view_root" ]; then
  problem=$(view_problem)
  [ -z "$problem" ] || die "nothing is placed: $problem"
fi
# The team of each folder under --state-root that holds a configuration.
team_names() {
  find "$state_root" -mindepth 2 -maxdepth 2 -name config.json | while IFS= read -r file; do
    folder="${file%/*}"
    team="${folder##*/}"
    case "$team" in '' | -* | *[!a-z0-9-]*) continue ;; esac
    [ "${#team}" -le 32 ] || continue
    printf '%s\n' "$team"
  done
}
# With no team found, the program would be put in use with no copy written by it.
if [ "$switched_on" -eq 1 ] && [ -z "$(team_names)" ]; then
  die "nothing is placed: the copies are switched on and no folder under $state_root holds the configuration of a team"
fi
if [ -d "$target" ] && [ "$(readlink "$target/node" || true)" != "$node" ]; then
  die "nothing is placed: the program of this commit is there with another node than $node"
fi
printf 'fixed.json: %s\n' "$fixed"

work=$(mktemp -d)
cache_work=''
# Set while fixed.json holds what this run wrote and `current` does not yet point at the commit.
fixed_changed=0
restore_fixed() {
  [ "$fixed_changed" -eq 1 ] || return 0
  # A signal can end the run between the change of the link and the note of it: what goes with the new program then stays. The link of a commit that is placed
  # again does not change, so that run is gone back on like any other.
  { [ "$previous" = "$commit" ] || [ "$(readlink "$programs/current" || true)" != "$commit" ]; } || return 0
  if [ -f "$kept" ]; then mv "$kept" "$settings/fixed.json"; else rm -f "$settings/fixed.json"; fi
}
# The folders another account was given are closed before they are removed, also when a signal ends the run while that account's program writes in them.
cleanup() {
  # A second signal does not end the closing and removing halfway.
  trap '' HUP INT TERM
  restore_fixed || echo "$settings/fixed.json could not be put back: what it was is in $kept" >&2
  if [ -n "$cache_work" ]; then
    # Closed first. A folder that cannot be closed is removed all the same, as is meant: `rm` follows no link, so nothing outside it is removed.
    for given in "$cache_work/home" "$cache_work/made"; do
      [ ! -d "$given" ] || take_folder "$given" || true
    done
  fi
  rm -rf "$work"
  [ -z "$cache_work" ] || rm -rf "$cache_work"
}
trap cleanup EXIT
# A shell need not run the trap of EXIT when a signal ends it, so each signal is made an exit.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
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
# The new program compares the marker with the folders given, before anything in use is changed. Root runs none of it.
if [ "$switched_on" -eq 1 ]; then
  (cd / && sudo -u "$service_user" -- /usr/bin/env -i PATH="$PATH" "$target/node" --no-warnings "$target/src/service/marker-check.ts" "$state_root" "$view_root" </dev/null) ||
    die "the program is placed in $target and not used: view.json is to name the folders given"
fi
no_cache() { echo "no compile cache: $1; each call of $session_user compiles the program"; }
# Closes a folder to every account but root, so that nothing is put into it or renamed in it from then on. Its owner can have given itself an access list, which
# allows what the mode does not, so the list goes before the mode is set.
take_folder() {
  [ "$is_root" -eq 0 ] || chown 0:0 "$1"
  drop_access_lists "$1"
  chmod 700 "$1"
}
# `nobody` asks node for its version and runs the program once with a cache folder of its own; root runs none of the program. Node runs what a cache file holds,
# so whoever makes the files chooses the code the session account judges with: the service account, which has processes of its own, does not make them. Another
# process of `nobody` that runs at the same time could change what is made, and that is accepted; some Linux systems run a service as `nobody` all the time. Root
# then closes the folder from the top down, looks at what is in it, and makes new files of the plain ones: what another name leads to is never read or changed.
make_cache() {
  # A try without root has no other account to run as.
  as_builder=''
  builder=$(id -un)
  if [ "$is_root" -eq 1 ]; then
    builder=nobody
    as_builder="sudo -u $builder --"
    id -u "$builder" >/dev/null 2>&1 || { no_cache "there is no account $builder"; return 0; }
  fi
  version=$(cd / && $as_builder env -i PATH="$PATH" "$target/node" --version </dev/null 2>/dev/null) || version=''
  case "${version#v}" in "$version" | '' | [!0-9]* | *[!0-9.]*) no_cache "$node does not say its version"; return 0 ;; esac
  session_uid=$(id -u "$session_user" 2>/dev/null) || { no_cache "there is no account $session_user"; return 0; }
  # One with nothing in it holds no cache.
  [ -z "$(find "$target/cache" -mindepth 1 -maxdepth 1 -type d -name "$version-*-$session_uid" ! -empty 2>/dev/null)" ] || return 0
  # The two folders the program is given stand in one of root's, so that the account that owns them cannot put other names in their places.
  chmod 711 "$cache_work"
  mkdir "$cache_work/made" "$cache_work/home"
  [ "$is_root" -eq 0 ] || chown "$builder" "$cache_work/made" "$cache_work/home"
  ran=0
  (cd "$cache_work/home" && $as_builder env -i PATH="$PATH" HOME="$cache_work/home" NODE_COMPILE_CACHE="$cache_work/made" \
    "$target/node" --no-warnings "$target/src/cli.ts" help </dev/null >/dev/null 2>&1) || ran=$?
  # Both folders are root's again before they are looked at or removed, whatever the program did.
  take_folder "$cache_work/home"
  take_folder "$cache_work/made"
  [ "$ran" -eq 0 ] || { no_cache "the program did not run as $builder"; return 0; }
  folder=$(find "$cache_work/made" -mindepth 1 -maxdepth 1)
  [ -n "$folder" ] || { no_cache "node made none"; return 0; }
  other_name="a name that is not the folder of node $version"
  [ -d "$folder" ] && [ ! -L "$folder" ] && [ "$(printf '%s\n' "$folder" | wc -l)" -eq 1 ] || not_plain "$other_name"
  # `<version>-<architecture>-<tag>-<number of the account>`, and node reads it only under the number of the account that runs it. The first three are read out,
  # and the rest is left: the number of `nobody` is negative on some systems.
  rest="${folder##*/}"
  case "$rest" in "$version"-*-*-*) ;; *) not_plain "$other_name" ;; esac
  rest="${rest#"$version"-}"
  architecture="${rest%%-*}"
  rest="${rest#*-}"
  tag="${rest%%-*}"
  case "$architecture" in '' | *[!a-z0-9_]*) not_plain "$other_name" ;; esac
  case "$tag" in '' | *[!0-9a-f]*) not_plain "$other_name" ;; esac
  take_folder "$folder"
  [ -z "$(find "$folder" -mindepth 1 \( ! -type f -o ! -links 1 -o -name '*[!A-Za-z0-9._-]*' \))" ] || not_plain "what is not a plain file with one name"
  [ -n "$(find "$folder" -mindepth 1)" ] || { no_cache "node made none"; return 0; }
  name="$version-$architecture-$tag-$session_uid"
  mkdir -p "$target/cache"
  rm -rf "$target/cache/.new" "$target/cache/$name"
  mkdir "$target/cache/.new"
  find "$folder" -type f -exec sh -c 'to="$1"; shift; cp -- "$@" "$to"' copy "$target/cache/.new/" '{}' +
  chmod -R u=rwX,go=rX "$target/cache"
  [ "$(uname)" != Darwin ] || chmod -R -N "$target/cache"
  mv "$target/cache/.new" "$target/cache/$name"
  echo "placed the compile cache in $target/cache"
}
not_plain() {
  echo "no compile cache is placed: $builder made $1" >&2
  exit 3
}
# In a shell of its own, which stops at the first command that fails: nothing is taken from a folder that was not closed.
cache_work=$(mktemp -d /tmp/scrum-harness-cache.XXXXXX)
set +e
(
  set -e
  make_cache
)
made_status=$?
set -e
cache_is_odd=0
case "$made_status" in
  0) ;;
  3) cache_is_odd=1 ;;
  *) no_cache "making it failed" ;;
esac

# The folder of the copies is the service account's to write and the group's to read: the account that writes the copy of a team makes the team's folder in it.
make_view_folder() {
  folder="$root$view_root"
  [ ! -d "$folder" ] || return 0
  mkdir -p "$(dirname "$folder")"
  mkdir "$folder"
  drop_access_lists "$folder"
  [ "$is_root" -eq 0 ] || chown "$service_user:$view_group" "$folder"
  # After the owner, for giving a folder away can drop the bit for the group.
  chmod 2750 "$folder"
}
# Has a program write the copy of each team. It runs as the service account, told that the session account called it, which root may say. The second argument is
# `yes` where `current` points at the program, and `no` before.
publish_copies() {
  session_uid=$(id -u "$session_user") || return 1
  teams=$(team_names)
  [ -n "$teams" ] || { echo "no folder under $state_root holds the configuration of a team" >&2; return 1; }
  # The names hold nothing that splits or matches.
  for team in $teams; do
    sudo -u "$service_user" -- /usr/bin/env SUDO_UID="$session_uid" "$1/bin/scrum-service" publish --team "$team" --in-use "$2" </dev/null ||
      { echo "the copy of team $team was not written" >&2; return 1; }
  done
}
# Runs a command of the program before as the service account.
run_previous() {
  (cd / && sudo -u "$service_user" -- /usr/bin/env HOME="$service_home" PATH="$programs/$previous:$search_path" "$programs/$previous/bin/scrum" "$@" </dev/null)
}
# The runtime server of the program before holds that program in memory. It is asked to end by its own program, which knows where it listens, unless the node was
# given another place or runtime folder: then it ends by itself once no call has reached it for a while. Its process is waited for, up to 30 seconds: its number
# is read, as the service account, from the lock beside its socket.
stop_server() {
  { [ -n "$previous" ] && [ "$previous" != "$commit" ] && [ -x "$programs/$previous/bin/scrum" ]; } || return 0
  socket=$(run_previous runtime-socket) || socket=''
  server=''
  [ -z "$socket" ] || server=$(sudo -u "$service_user" -- cat "$socket.lock" 2>/dev/null) || server=''
  run_previous runtime-stop || { echo "the runtime server of $previous could not be asked to end"; return 0; }
  case "$server" in '' | 0* | *[!0-9]*) return 0 ;; esac
  waited=0
  while kill -0 "$server" 2>/dev/null; do
    [ "$waited" -lt 30 ] || { echo "the runtime server of $previous still runs: what it changes from now on is in the copies from the next turn of the timer"; return 0; }
    sleep 1
    waited=$((waited + 1))
  done
}
# Points `current` at the commit. The link is made beside it and renamed over it, so that there is always one.
point_current() {
  # One that a run before left.
  rm -f "$programs/current.new"
  ln -s "$commit" "$programs/current.new"
  # Each system's `mv` is told to replace the link itself, not to move into the folder it leads to.
  if [ "$(uname)" = Darwin ]; then replace_link=-h; else replace_link=-T; fi
  mv "$replace_link" "$programs/current.new" "$programs/current"
}
# What fixed.json is while `current` stays as it is. One that a cut-off run left is not written over: it is the older of the two.
keep_fixed() {
  { [ ! -f "$kept" ] && [ -f "$settings/fixed.json" ]; } || return 0
  cp -p "$settings/fixed.json" "$kept.new"
  mv "$kept.new" "$kept"
}

[ -z "$view_root" ] || make_view_folder
previous=$(readlink "$programs/current" || true)
previous="${previous##*/}"
kept="$settings/fixed.json.before-${previous:-none}"
keep_fixed
printf '%s\n' "$fixed" >"$settings/fixed.json.new"
chmod 644 "$settings/fixed.json.new"
drop_access_lists "$settings/fixed.json.new"
fixed_changed=1
mv "$settings/fixed.json.new" "$settings/fixed.json"
if [ "$switched_on" -eq 1 ] && ! publish_copies "$target" no; then
  die "the program is placed in $target and not used: current and fixed.json are as they were"
fi
point_current
fixed_changed=0
find "$settings" -maxdepth 1 -name 'fixed.json.before*' -exec rm -f {} +
echo "placed commit $commit in $target"
if [ "$switched_on" -eq 1 ]; then
  unwritten=0
  # At once, for a session that the program before started while the two changed places: its first tool call is not far off.
  publish_copies "$target" yes || unwritten=1
  stop_server
  # Again, for what the program before changed until it ended.
  publish_copies "$target" yes || unwritten=1
  [ "$unwritten" -eq 0 ] || { echo "current points at the new program, and a copy holds what was written before it did" >&2; exit 1; }
fi
echo "check it as the session account: sudo -u $service_user $programs/current/bin/scrum-service check"
exit "$cache_is_odd"
