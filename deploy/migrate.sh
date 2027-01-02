#!/usr/bin/env bash
#
# Moves an existing single-host Roomote deployment between distributions, for
# example from upstream RooCodeInc/Roomote to this fork, and back.
#
#   curl -fsSL https://kongyo2.github.io/Roomote/migrate.sh | sudo bash -s -- --check
#   curl -fsSL https://kongyo2.github.io/Roomote/migrate.sh | sudo bash
#   curl -fsSL https://kongyo2.github.io/Roomote/migrate.sh | sudo bash -s -- --back
#
# Data, secrets and domain stay in place. Images are downloaded and a backup is
# taken before anything is replaced; a failed switch restores the old files and
# restarts the old release. Safe to re-run.
set -euo pipefail

# One function called on the last line, so a truncated download runs nothing.
main() {
# The script itself is standard input when it is piped into bash; keep the
# commands below away from it. Questions are asked on /dev/tty.
exec </dev/null

# Disk space in MB (1024 x 1024 bytes) for one app image plus one worker image.
# Measured on x86_64 with Docker 29 and its containerd image store, which keeps
# the downloaded layers next to the unpacked files: 2630 + 8407 = 11037 MB for
# develop-4db204e6, and 2628 + 8349 MB for upstream's v1.25.3. The figure adds a
# margin of 16 %. The app image counts as one quarter of it. Images of optional
# services (Brain, judgment) are not included; the disk line names them when they
# have to be downloaded.
images_estimate_mb=12800

usage() {
  cat <<'EOF'
usage: migrate.sh [options]

Options:
  --check                Show what would change, then stop
  --back                 Return to the distribution and version used before the
                         last switch
  --version <tag>        Target image tag (default: newest published build)
  --repo <owner/name>    Target repository (default: kongyo2/Roomote)
  --yes                  Do not ask for confirmation
  --skip-backup          Do not create a backup first
  --skip-disk-check      Continue with little free disk space
  --allow-newer-schema   Switch although the target release does not know the
                         newest database migration
  --help                 Show this help

Environment overrides:
  ROOMOTE_FETCH_BASE     Mirror for the version lookup and deployment files
EOF
}
log() { printf '==> %s\n' "$*"; }
report='' # set during a recovery; keeps the messages that a lost SSH session misses
warn() {
  [ -z "$report" ] || printf 'warning: %s\n' "$*" 2>/dev/null >>"$report" || true
  printf 'warning: %s\n' "$*" >&2 && return
  # Ctrl-C also ends the `tee` that the output was piped to. What happens to
  # the deployment after that has to be visible; use the terminal, if any.
  trap '' TTOU
  if { : >/dev/tty; } 2>/dev/null; then exec 2>/dev/tty; else exec 2>/dev/null; fi
  printf 'warning: %s\n' "$*" >&2
}
die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

default_repo='kongyo2/Roomote'
repo=''
version=''
back='false' check='false' assume_yes='false' skip_backup='false'
skip_disk_check='false' allow_newer_schema='false'
while [ "$#" -gt 0 ]; do
  case "$1" in
    --check) check='true' ;;
    --back) back='true' ;;
    --yes | -y) assume_yes='true' ;;
    --skip-backup) skip_backup='true' ;;
    --skip-disk-check) skip_disk_check='true' ;;
    --allow-newer-schema) allow_newer_schema='true' ;;
    --version | --repo)
      [ -n "${2:-}" ] || die "$1 needs a value"
      if [ "$1" = '--version' ]; then version="$2"; else repo="$2"; fi
      shift
      ;;
    --help | -h)
      usage
      return 0
      ;;
    *)
      usage >&2
      die "unknown option: $1"
      ;;
  esac
  shift
done
if [ "$back" = 'true' ] && [ -n "$repo$version" ]; then
  die '--back uses the recorded repository and version; do not combine it with --repo or --version'
fi
repo="${repo:-$default_repo}"

# Everything that becomes part of a URL, an image name or a file is checked
# against these first. Only tags that never move are accepted as a target, so
# that the deployment files always belong to the image.
version_pattern='^(v[0-9][A-Za-z0-9._-]*|develop-[0-9a-f]{8})$'
check_repo() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]*[A-Za-z0-9_-]$ ]] || die "invalid repository: '$1'"
}
check_image_base() { # <registry>/<namespace>
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?(/[a-z0-9]+([._-]+[a-z0-9]+)*)+$ ]] ||
    die "invalid image registry or namespace: '$1'"
}
check_repo "$repo"

# Tests point the script at a temporary root, like the host CLI.
root='/opt/roomote'
cli='/usr/local/bin/roomote'
if [ "${ROOMOTE_TEST_MODE:-}" = 'true' ] && [ -n "${ROOMOTE_INSTALL_ROOT:-}" ]; then
  root="$ROOMOTE_INSTALL_ROOT"
  cli="$root/bin/roomote"
else
  [ "$(id -u)" -eq 0 ] || die 'run as root, for example with sudo bash'
  unset ROOMOTE_INSTALL_ROOT
fi
env_file="$root/.env"
compose_file="$root/docker-compose.prod.yml"
caddy_file="$root/caddy/Caddyfile"
marker="$root/backups/.switch-in-progress"
for command in docker curl flock setsid; do
  command -v "$command" >/dev/null 2>&1 || die "$command is required"
done
# curl follows a redirect from https to http by default. What is downloaded here
# runs as root, so a redirect may lead only to https.
curl() { command curl --proto-redir =https "$@"; }
docker info >/dev/null || die 'Docker does not answer; is it running?'

# Compose prefers exported variables over .env. Left over from a root shell,
# these would start something else than the configured deployment.
unset COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_FILE DATABASE_URL IMAGE_REGISTRY \
  IMAGE_NAMESPACE ROOMOTE_REPO ROOMOTE_VERSION DOCKER_WORKER_IMAGE MODAL_BASE_IMAGE_REF

# --- Checkout deployments ----------------------------------------------------

if [ ! -f "$env_file" ]; then
  checkout="$(docker ps -a --filter label=com.docker.compose.project=roomote \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u | sed -n '1p')"
  # The installer never writes that Compose file; a checkout can be in $root, too.
  [ "$checkout" != "$root" ] || [ -f "$root/docker-compose.self-host.yml" ] ||
    die "$env_file is missing, but its containers exist. Nothing was changed. Put the file back from a backup first; a new one would not match the existing data."
  if [ -n "$checkout" ]; then
    cat >&2 <<EOF
error: this host runs Roomote from a source checkout in

  $checkout

Nothing was changed. Do not run the one-command installer here: it would attach
new secrets to the existing database volume. Follow "Move a source checkout" in
https://github.com/$repo/blob/develop/SELF_HOSTING.md#move-a-source-checkout
inside that directory instead.
EOF
    exit 1
  fi
  die "$env_file not found and no Roomote containers exist; is Roomote installed on this host?"
fi

# The lock is inherited by every command started from here. After this script
# was killed, a backup or upgrade that it started can still be running; the
# next run must not restore files underneath it.
exec 9<"$root"
flock -n 9 || die 'another switch, or a backup or upgrade it started, is still running on this host. Wait until it has finished, then try again.'
mkdir -p "$root/backups"

read_env_value() {
  awk -v key="$1" '
    BEGIN { pattern = "^[[:space:]]*(export[[:space:]]+)?" key "=" }
    $0 ~ pattern { sub(/^[^=]*=/, ""); print; exit }
  ' "$env_file"
}
set_env_value() { # replaces the file in one step; a full disk cannot truncate it
  # Beside the target: backups/ can be a link to another filesystem.
  (umask 077 && awk -v key="$1" -v value="$2" '
    BEGIN { pattern = "^[[:space:]]*(export[[:space:]]+)?" key "=" }
    $0 ~ pattern { if (!seen) print key "=" value; seen = 1; next }
    { print }
    END { if (!seen) print key "=" value }
  ' "$env_file" >"$env_file.switching")
  chmod 600 "$env_file.switching"
  mv -f "$env_file.switching" "$env_file"
}
compose() { docker compose --env-file "$env_file" -f "$compose_file" "$@"; }
# Compose installs its own signal handlers, so ignoring signals here does not
# protect it: in a session of its own it never receives the terminal's Ctrl-C,
# and with a file as its output it does not die when the reader of a pipe does.
compose_detached() { # <output file> <arguments>
  local output="$1"
  shift
  # A disk without room for a log must not prevent the start.
  (umask 077 && : >>"$output") 2>/dev/null || output='/dev/null'
  setsid -w docker compose --env-file "$env_file" -f "$compose_file" "$@" >>"$output" 2>&1
}
unhealthy_services() { # one "<service> (<state>)" per line
  local config expected services ids states=''
  config="$(compose config)" || return 1
  # Services that keep running, and therefore must have a container. The others
  # run once, and their containers may have been pruned since.
  expected="$(awk '
    /^[^ ]/ { inside = ($0 == "services:"); next }
    inside && /^  [^ ].*:$/ { service = $1; sub(/:$/, "", service) }
    inside && /^    restart: / && $2 !~ /^["\047]?no["\047]?$/ { print service }
  ' <<<"$config" | paste -sd' ' -)" || return 1
  services="$(compose config --services)" || return 1
  # shellcheck disable=SC2086 # one word per service and container
  ids="$(compose ps -aq $services)" || return 1
  # shellcheck disable=SC2086
  [ -z "$ids" ] || states="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}|{{.HostConfig.RestartPolicy.Name}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' $ids)" || return 1
  awk -F'|' -v expected="$expected" '
    { seen[$1] = 1 }
    $2 != "" && $2 != "no" && ($3 != "running" || $4 == "unhealthy") { print $1 " (" ($3 == "running" ? $4 : $3) ")" }
    END {
      count = split(expected, names, " ")
      for (i = 1; i <= count; i++) if (!(names[i] in seen)) print names[i] " (no container)"
    }
  ' <<<"$states"
}
site_for_repo() {
  if [ "$1" = 'RooCodeInc/Roomote' ]; then
    printf '%s' 'https://get.roomote.dev'
  else
    printf 'https://%s.github.io/%s' "$(printf '%s' "${1%%/*}" | tr '[:upper:]' '[:lower:]')" "${1#*/}"
  fi
}
# Compose before v2.39 asks for a TTY when standard output is a terminal and
# then fails because standard input is not one. Piping the output avoids that,
# also with host CLIs that are already released.
run_cli() { bash "$@" | cat; }
confirm() { # <question>
  [ "$assume_yes" = 'false' ] || return 0
  { : </dev/tty; } 2>/dev/null || die 'no terminal to ask for confirmation; nothing was changed. Pass --yes to continue without a question'
  printf '%s [y/N] ' "$1" >/dev/tty
  local answer=''
  read -r answer </dev/tty || true
  case "$answer" in y | Y | yes) ;; *) die 'canceled; nothing was changed' ;; esac
}

# <saved name>|<installed file>|<mode>
saved_files=".env|$env_file|600
docker-compose.prod.yml|$compose_file|600
Caddyfile|$caddy_file|600
roomote|$cli|755"

# An interrupted backup leaves a plain database dump and a copy of .env behind,
# because the v1.25.3 CLI fails in its own cleanup. Only what was created after
# the marker belongs to this switch. -H: backups/ can be a symbolic link.
remove_leftovers() {
  find -H "$root/backups" -maxdepth 1 -newer "$marker" \
    \( -name '.backup-staging.*' -o -name '.upgrade-staging.*' -o -name 'before-switch-*.partial' \) -exec rm -rf {} +
  rm -rf "$root"/backups/.switch-staging.* "$env_file.switching"
}

# Roomote removes the stopped container of a task that it has given up, by its
# name and minutes after it runs again. Another name keeps the work.
rename_stopped_tasks() { # <saved directory> <container>...
  local saved_dir="$1" task renamed names=''
  shift
  for task in "$@"; do
    renamed="$task-stopped-${saved_dir##*-}" # the same when a later run continues
    case "$task" in *-stopped-*) renamed="$task" ;; esac
    if docker rename "$task" "$renamed" 2>/dev/null || docker container inspect "$renamed" >/dev/null 2>&1; then
      names="$names$renamed"$'\n'
    elif docker container inspect "$task" >/dev/null 2>&1; then
      names="$names$task"$'\n'
    fi
  done
  printf '%s' "$names" >"$saved_dir/stopped-tasks.new" && mv "$saved_dir/stopped-tasks.new" "$saved_dir/stopped-tasks"
}

# Puts the saved release back and starts it. Also covers a failed backup, where
# the files are unchanged but the services are stopped. Returns 1 when a file
# could not be restored and 2 when the release did not start completely.
recover() { # <saved directory>
  # A dropped SSH session or an impatient Ctrl-C must not stop this.
  trap '' HUP INT TERM PIPE
  remove_leftovers # first, because the disk may be full
  report="$1/recovery.log"
  (umask 077 && : >>"$report") 2>/dev/null || report=''
  warn "Restoring the previous deployment from $1. This can take ten minutes and cannot be interrupted. Progress: $1/recovery.log"
  local name target mode status=0
  while IFS='|' read -r name target mode; do
    cmp -s "$1/$name" "$target" && continue
    install -m "$mode" "$1/$name" "$target.restoring" && mv -f "$target.restoring" "$target" || return 1
  done <<<"$saved_files"
  # The switch was interrupted between stopping the tasks and renaming them. A
  # stop can still be in progress; a task that keeps running is left alone.
  if grep -qv -- '-stopped-' "$1/stopped-tasks" 2>/dev/null; then
    # shellcheck disable=SC2046 # one word per container
    timeout 35 docker wait $(cat "$1/stopped-tasks") >/dev/null 2>&1 || true
    # shellcheck disable=SC2046
    rename_stopped_tasks "$1" $(grep -vxFf <(docker ps --format '{{.Names}}') "$1/stopped-tasks") || true
  fi
  compose_detached "$1/recovery.log" up -d --wait --wait-timeout 600 || status=2
  # Always: an earlier attempt may have restored the Caddyfile without getting
  # as far as this, and then the files no longer show that Caddy needs it.
  compose_detached "$1/recovery.log" restart caddy || status=2
  if [ "$status" -ne 0 ]; then
    tail -n 40 "$1/recovery.log" >&2 || true
    return "$status"
  fi
  rm -f "$marker"
}
bundle_of() { # <saved directory>; the backup of the same switch
  printf '%s/backups/before-%s.roomote' "$root" "${1##*/}"
}
# An earlier switch that failed late has already migrated the database. The
# backup of the next one then holds the newer schema as well, and only an older
# backup leads back to the old release. `way-back` names the saved directory that
# belongs to it, or says "none"; without that file it is not known.
way_back_of() { # <saved directory>; prints nothing when no such backup exists
  local dir
  dir="$(cat "$1/way-back" 2>/dev/null)" || dir="$1"
  [ ! -s "$(bundle_of "$dir")" ] || printf '%s' "$dir"
}
# The CLI's `restore` leaves tasks running with v1.25.3. The controller goes
# first, so that it does not start a queued one in the meantime.
restore_commands() { # <saved directory>
  local bundle
  bundle="$(bundle_of "$1")"
  cat <<EOF
                 sudo docker ps -q --filter label=com.docker.compose.project=roomote --filter label=com.docker.compose.service=controller | xargs -r sudo docker stop
                 sudo docker ps -q --filter name=roomote-worker- | xargs -r sudo docker stop -t 30
                 sudo install -m 755 $1/roomote $cli
                 sudo roomote restore $bundle --yes --passphrase-file $bundle.passphrase
EOF
}
replaced='' # set when a later run keeps a copy of edited files
mention_backup() { # <saved directory>
  local bundle copies="$1"
  bundle="$(bundle_of "$1")"
  [ ! -d "$replaced" ] || copies="$1 and $replaced"
  [ ! -s "$bundle" ] || [ "$(cat "$1/way-back" 2>/dev/null || printf '%s' "$1")" = "$1" ] ||
    warn "The backup of this switch already holds the newer database schema of an earlier one, so it does not lead back to the old release."
  [ ! -s "$bundle" ] ||
    warn "The backup taken before the switch is complete: $bundle, with its passphrase in $bundle.passphrase. Both contain secrets; delete them when you no longer need them."
  warn "The copies of the old files in $copies contain secrets. Delete them once Roomote works and you are satisfied."
}
mention_tasks() { # <saved directory>; nothing starts them again
  [ ! -s "$1/stopped-tasks" ] ||
    warn "These task containers were stopped for the backup and were not started again: $(paste -sd' ' "$1/stopped-tasks"). Work that was not pushed is only inside them; copy it out with \"sudo docker cp\", then remove them with \"sudo docker rm\"."
}
explain_failed_recovery() { # <saved directory> <status of recover>
  mention_tasks "$1"
  if [ "$2" -ne 2 ]; then
    warn "The old files could not be put back. They are in $1. Fix the cause shown above, then run this script again."
    mention_backup "$1"
    return
  fi
  local broken
  broken="$(unhealthy_services 2>/dev/null | paste -sd, -)" || broken=''
  warn "The old files are back in place, but the old release did not start completely. Not healthy: ${broken:-unknown}. The output of Docker Compose is in $1/recovery.log.
Find the cause with: sudo roomote logs <service>
When it is fixed, run this script again, or start Roomote with: sudo roomote up
If Roomote works but this script keeps stopping here, delete $marker; nothing else is left to restore."
  mention_backup "$1"
  local way_back
  way_back="$(way_back_of "$1")"
  [ -z "$way_back" ] ||
    warn "Last resort, only if the old release cannot be started: return to the moment of the backup $(bundle_of "$way_back"), losing everything since:
$(restore_commands "$way_back")"
}

# A previous run that was killed outright left its marker behind.
if [ -f "$marker" ]; then
  { read -r marked_dir && read -r marked_from && read -r marked_to; } <"$marker" ||
    die "$marker is damaged; compare $root/backups/switch-* with the current files, then delete it"
  for name in .env docker-compose.prod.yml Caddyfile roomote; do
    [ -s "$marked_dir/$name" ] ||
      die "an earlier switch was interrupted, but $marked_dir/$name is missing. Nothing was changed. Put the old files back by hand, then delete $marker"
  done
  current="$(read_env_value IMAGE_NAMESPACE)"
  current="${current:-roocodeinc}|$(read_env_value ROOMOTE_VERSION)"
  # A half-finished switch has the old or the new value in each place, or no
  # value at all when the kill truncated the file.
  same='true'
  case "${current%%|*}" in "${marked_from%%|*}" | "${marked_to%%|*}") ;; *) same='false' ;; esac
  case "${current#*|}" in "${marked_from#*|}" | "${marked_to#*|}") ;; *) same='false' ;; esac
  [ -s "$env_file" ] && [ "${current#*|}" != '' ] || same='true'
  [ "$same" = 'true' ] ||
    die "an earlier switch was interrupted, but this deployment was changed afterwards (now ${current#*|}). If it works, delete $marker and run this script again. The files from before that switch are in $marked_dir."
  warn "an earlier switch to ${marked_to#*|} was interrupted; ${marked_from#*|} has to be restored first, from $marked_dir"
  # Whatever is there now may contain edits made since; keep a copy.
  replaced="$root/backups/replaced-$(date +%F-%H%M%S)-$$"
  differing=''
  while IFS='|' read -r name target mode; do
    [ ! -e "$target" ] || cmp -s "$marked_dir/$name" "$target" || differing="$differing $name"
  done <<<"$saved_files"
  [ -z "$differing" ] ||
    warn "these files differ from the saved ones and will be replaced, with any edits made since:$differing. Their current contents will be kept in $replaced"
  [ "$check" = 'false' ] || die 'nothing was changed; run without --check to restore it'
  confirm "Restore and start ${marked_from#*|}?"
  if [ -n "$differing" ]; then
    remove_leftovers # the copy needs space, too
    mkdir -m 700 "$replaced"
    while IFS='|' read -r name target mode; do
      case "$differing " in
        *" $name "*)
          install -m "$mode" "$target" "$replaced/$name" && cmp -s "$target" "$replaced/$name" ||
            die "could not copy $target to $replaced; nothing was restored"
          ;;
      esac
    done <<<"$saved_files"
  fi
  recover "$marked_dir" || {
    explain_failed_recovery "$marked_dir" "$?"
    exit 1
  }
  warn "${marked_from#*|} is running again. No data was lost."
  mention_tasks "$marked_dir"
  mention_backup "$marked_dir"
  report=''
  trap - HUP INT TERM PIPE
fi

for file in "$compose_file" "$caddy_file" "$cli"; do
  [ -f "$file" ] || die "$file not found; this deployment is incomplete"
done

# --- Source and target -------------------------------------------------------

old_repo="$(read_env_value ROOMOTE_REPO)"
old_repo="${old_repo:-RooCodeInc/Roomote}"
old_registry="$(read_env_value IMAGE_REGISTRY)"
old_registry="${old_registry:-ghcr.io}"
old_namespace="$(read_env_value IMAGE_NAMESPACE)"
old_namespace="${old_namespace:-roocodeinc}"
old_version="$(read_env_value ROOMOTE_VERSION)"
[ -n "$old_version" ] || die "ROOMOTE_VERSION is not set in $env_file"
# The host CLI takes these literally, so quotes around them never worked either.
check_repo "$old_repo"
check_image_base "$old_registry/$old_namespace"
[[ "$old_version" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || die "invalid ROOMOTE_VERSION in $env_file: '$old_version'"

registry='ghcr.io'
namespace=''
if [ "$back" = 'true' ]; then
  record="$(read_env_value ROOMOTE_SWITCHED_FROM)"
  [ -n "$record" ] || die 'no earlier switch is recorded; use --repo and --version instead'
  IFS='|' read -r repo registry namespace version <<<"$record"
  [ -n "$version" ] || die "ROOMOTE_SWITCHED_FROM in $env_file is damaged; use --repo and --version instead"
  check_repo "$repo"
fi
namespace="${namespace:-$(printf '%s' "${repo%%/*}" | tr '[:upper:]' '[:lower:]')}"
check_image_base "$registry/$namespace"

if [ "$registry/$namespace" = "$old_registry/$old_namespace" ] && [ "$repo" = "$old_repo" ]; then
  log "This deployment already runs $repo ($old_version). Nothing to do."
  docker image inspect "$old_registry/$old_namespace/roomote-app:$old_version" >/dev/null 2>&1 ||
    warn 'its application image is missing; an earlier installation did not finish'
  log 'Use "sudo roomote upgrade" to update or repair it.'
  return 0
fi

# Same lookup order as deploy/install.sh.
fetch_base="${ROOMOTE_FETCH_BASE:-$(site_for_repo "$repo")}"
fetch_base="${fetch_base%/}"
if [ -z "$version" ]; then
  version="$(curl -fsSL --max-time 15 "$fetch_base/latest-version" 2>/dev/null | tr -d '[:space:]')" || version=''
fi
[[ "$version" =~ $version_pattern ]] ||
  die "no published build of $repo was found (got '${version:0:40}'); pass --version with a v* or develop-<8 hex digits> tag"

back_hint=''
[ "$back" = 'false' ] ||
  back_hint=". The way back downloads the files of $repo and its images from $registry again; if they cannot be reached now, try again later. Unless you deleted them, the files of $version are also in $root/backups/switch-*"
stage="$(mktemp -d "$root/backups/.switch-staging.XXXXXX")"
saved='' schema_note=''
finish() {
  local status="$?"
  trap '' HUP INT TERM PIPE # see recover
  trap - EXIT
  set +e
  rm -rf "$stage"
  if [ "$status" -ne 0 ] && [ -n "$saved" ]; then
    warn 'The switch failed.'
    # Restoring replaces the containers of a target that did not start, and
    # their logs, which are all that tells why, would be gone.
    if [ "$(read_env_value ROOMOTE_VERSION)" = "$version" ]; then
      if (umask 077 && timeout 60 docker compose --env-file "$env_file" -f "$compose_file" \
        logs --no-color --tail 200 >"$saved/failed-release.log" 2>&1); then
        warn "The last log lines of $version are in $saved/failed-release.log"
      else
        rm -f "$saved/failed-release.log" # incomplete, perhaps on a full disk
      fi
    fi
    if recover "$saved"; then
      warn "$old_repo $old_version is running again. No data was lost; the cause is shown above."
      mention_tasks "$saved"
      mention_backup "$saved"
    else
      explain_failed_recovery "$saved" "$?"
    fi
    [ -z "$schema_note" ] || warn "$schema_note"
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM

download() { # <site> <repository> <version> <repository path> <target>
  local url
  for url in "$1/raw/$3/$4" "https://raw.githubusercontent.com/$2/${3#develop-}/$4"; do
    # An error page delivered with status 200 is not a deployment file.
    if curl -fsSL --connect-timeout 15 --max-time 120 "$url" -o "$5" 2>/dev/null &&
      [ -s "$5" ] && [ "$(head -c 1 "$5")" != '<' ]; then
      return 0
    fi
  done
  rm -f "$5"
  return 1
}

# The files are stored as a small mirror, which the target's CLI reads later:
# exactly what was checked here is installed, without another download. CLIs
# ask for the version or, for builds without a release, for `develop`.
log "Checking $repo $version"
files="$stage/site/raw/$version"
for path in deploy/compose/docker-compose.prod.yml deploy/caddy/Caddyfile \
  deploy/host/roomote packages/db/drizzle/meta/_journal.json; do
  mkdir -p "$files/$(dirname "$path")"
  download "$fetch_base" "$repo" "$version" "$path" "$files/$path" ||
    die "could not download $path for $repo $version; nothing was changed$back_hint"
done
ln -s "$version" "$stage/site/raw/develop"
target_cli="$files/deploy/host/roomote"
bash -n "$target_cli" || die 'the downloaded roomote command is damaged; nothing was changed'
grep -q ROOMOTE_APP_DOMAIN "$files/deploy/caddy/Caddyfile" || die 'the downloaded Caddyfile is damaged; nothing was changed'
grep -q -- '--skip-backup' "$target_cli" || die "$repo $version is too old for this script"
# Builds from before the Pages site have a command that finds no develop-* build.
finds_updates='true'
[[ "$version" != develop-* ]] || grep -q 'github\.io' "$target_cli" || finds_updates='false'

target_compose() {
  IMAGE_REGISTRY="$registry" IMAGE_NAMESPACE="$namespace" ROOMOTE_VERSION="$version" \
    docker compose --project-directory "$root" --env-file "$env_file" \
    -f "$files/deploy/compose/docker-compose.prod.yml" "$@"
}
target_compose config >/dev/null || die "the Compose file of $repo $version does not accept this configuration; nothing was changed"

# --- Preflight ---------------------------------------------------------------

app_image="$registry/$namespace/roomote-app:$version"
worker_image="$registry/$namespace/roomote-worker:$version"
old_worker_image="$(read_env_value DOCKER_WORKER_IMAGE)"
have_image() { docker image inspect "$1" >/dev/null 2>&1; }
target_images="$(target_compose config --images)" || die 'could not list the images of the target; nothing was changed'
images_mb=0 other_images=''
have_image "$app_image" || images_mb=$((images_estimate_mb / 4))
have_image "$worker_image" || images_mb=$((images_mb + images_estimate_mb * 3 / 4))
while read -r image; do
  [ -n "$image" ] && ! have_image "$image" || continue
  case "$image" in "$app_image" | "$worker_image") ;; *) other_images="$other_images ${image%%@*}" ;; esac
  # Images pinned by digest do not depend on the release, and `docker manifest
  # inspect` wrongly rejects some of them.
  case "$image" in *@sha256:*) continue ;; esac
  docker manifest inspect "$image" >/dev/null 2>&1 ||
    die "image $image is not available; nothing was changed$back_hint"
done <<<"$(printf '%s\n' "$target_images" "$app_image" "$worker_image" | sort -u)"

# The command is installed last, after the database migration.
[ -w "$cli" ] && [ -w "$(dirname "$cli")" ] ||
  die "$cli cannot be replaced: the file or its directory is not writable. Nothing was changed. Look for a read-only mount, or for an immutable flag with lsattr, then try again."

# The backup ends by starting the old release and waiting for it, and so does a
# recovery. Neither can succeed with a service that was broken before.
broken="$(unhealthy_services)" || die 'could not read the state of the services; nothing was changed'
if [ -n "$broken" ]; then
  broken="$(paste -sd, - <<<"$broken")"
  [ "$skip_backup" = 'true' ] ||
    die "the current deployment is not healthy: $broken. Nothing was changed. Start it with \"sudo roomote up\" or find the cause with \"sudo roomote logs <service>\", then try again. --skip-backup continues anyway, without a backup."
  warn "the current deployment is not healthy: $broken. If the switch fails, it comes back in the same state."
fi

if [ "$skip_backup" = 'false' ]; then
  command -v openssl >/dev/null 2>&1 || die 'openssl is required for the backup'
  # `roomote upgrade` never updates the command itself, so it can be older than
  # the release.
  if ! grep -q -- '--include-redis' "$cli" || ! grep -q 'gbrain\.sql' "$cli"; then
    die "$cli is too old for a complete backup. Nothing was changed. Update only this command, then run this script again:
  sudo curl -fsSL https://raw.githubusercontent.com/$old_repo/${old_version#develop-}/deploy/host/roomote -o $cli"
  fi
  # The CLI's backup needs every current image, including the worker.
  if [ -n "$old_worker_image" ] && ! have_image "$old_worker_image"; then
    images_mb=$((images_mb + images_estimate_mb * 3 / 4))
  fi
  # It also refuses images that no registry knows, after the long download.
  current_images="$(compose config --images)" || die 'could not list the current images; nothing was changed'
  while read -r image; do
    [ -n "$image" ] && have_image "$image" || continue
    [ -n "$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image")" ] ||
      die "image $image has no registry digest, as after a local build, and the backup cannot record such an image. Nothing was changed. Push it to a registry, or set the published image in $env_file, then try again. Or make a backup of your own and pass --skip-backup."
  done <<<"$current_images
$old_worker_image"
fi

postgres_image="$(awk '$1 == "image:" && $2 ~ /^pgvector\// { print $2; exit }' "$compose_file")"
[ -n "$postgres_image" ] || die "no pgvector image found in $compose_file; cannot read the database"
network="$(read_env_value ROOMOTE_COMPOSE_NETWORK)"
db_query() {
  docker run --rm --network "${network:-roomote_default}" --env-file "$env_file" "$postgres_image" \
    sh -c 'psql "$DATABASE_URL" -Atqc "$1"' sh "$1"
}
# drizzle applies only migrations newer than the newest applied one. A target
# that does not contain that one is older, or has a different history, and would
# run against a schema it does not know.
applied="$(db_query 'select max(created_at) from drizzle.__drizzle_migrations')" ||
  die 'could not read the database; start Roomote first with: sudo roomote up'
known="$(sed -n 's/^ *"when": *\([0-9]*\),*$/\1/p' "$files/packages/db/drizzle/meta/_journal.json")"
[[ "$applied" =~ ^[0-9]+$ && "$known" =~ ^[0-9] ]] || die 'could not compare the database schema versions; nothing was changed'
if ! grep -qx "$applied" <<<"$known" && [ "$allow_newer_schema" = 'false' ]; then
  die "the database is newer than $repo $version. Nothing was changed. Choose a newer build, or restore a backup taken on the old release. If the target is exactly one release older, --allow-newer-schema continues."
fi
# The same check will stand in the way of --back when this switch adds migrations,
# or when an earlier attempt, which failed later on, has already added them.
newer_schema='false' way_back='' old_backup='a backup from before the switch' schema_age=''
[ -z "$(awk -v applied="$applied" '$1 > applied' <<<"$known")" ] || newer_schema='true'
if [[ "$old_version" =~ $version_pattern ]] &&
  download "$(site_for_repo "$old_repo")" "$old_repo" "$old_version" packages/db/drizzle/meta/_journal.json "$stage/published"; then
  if grep -qE "\"when\": *$applied,*\$" "$stage/published"; then
    way_back='this'
  else
    newer_schema='true' way_back='none'
    for dir in "$root"/backups/switch-*; do # in the order of their time
      if [ "$(cat "$dir/way-back" 2>/dev/null)" = "$dir" ] && [ -s "$(bundle_of "$dir")" ] &&
        [ "$(env_file="$dir/.env" read_env_value ROOMOTE_VERSION)" = "$old_version" ]; then
        way_back="$dir"
      fi
    done
    old_backup="the backup $(bundle_of "$way_back")"
    [ "$way_back" != 'none' ] || old_backup="a backup from before that earlier switch (none was found in $root/backups)"
    schema_age=' An earlier switch has already migrated this database, so the backup of this one will hold the newer schema, too, and does not lead back.'
  fi
fi

volume_mb() { # <service> <container path>
  local container source size
  container="$(compose ps -aq "$1" 2>/dev/null)" || container=''
  [ -n "$container" ] || { echo 0; return; }
  source="$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$2\"}}{{.Source}}{{end}}{{end}}" "$container")" || source=''
  # Files can disappear while du reads a live volume.
  size="$({ du -sm "$source" 2>/dev/null || true; } | cut -f1)"
  [[ -d "$source" && "$size" =~ ^[0-9]+$ ]] ||
    die "could not measure the $1 data; check the free space yourself and pass --skip-disk-check"
  echo "$size"
}
free_mb() { df -Pk "$1" | awk 'NR == 2 { print int($4 / 1024) }'; }
# The device, not the mount point: Docker's directory is often a bind mount.
disk_of() { df -Pk "$1" | awk 'NR == 2 { print $1 }'; }

if [ "$skip_disk_check" = 'true' ]; then
  disk_line='not checked'
else
  backup_mb=0
  if [ "$skip_backup" = 'false' ]; then
    brain_db="$(read_env_value GBRAIN_DATABASE_NAME)"
    brain_db="${brain_db:-gbrain}"
    [[ "$brain_db" =~ ^[A-Za-z0-9_]+$ ]] || die "invalid GBRAIN_DATABASE_NAME in $env_file"
    database_mb="$(db_query "select ceil(coalesce(sum(pg_database_size(datname)), 0) / 1048576) from pg_database where datname in (current_database(), '$brain_db')")" || database_mb=''
    [[ "$database_mb" =~ ^[0-9]+$ ]] || die 'could not measure the database'
    files_mb=0
    case "$(read_env_value S3_ENDPOINT)" in
      '' | http://minio:9000 | https://minio:9000) files_mb="$(volume_mb minio /data)" ;;
    esac
    redis_mb="$(volume_mb redis /data)"
    brain_mb="$(volume_mb gbrain /data)"
    # The backup holds plain copies and the encrypted bundle at the same time.
    backup_mb=$((2 * (database_mb + files_mb + redis_mb + brain_mb) + 1024))
  fi
  docker_root="$(docker info --format '{{.DockerRootDir}}')"
  # Newer Docker installations keep images in containerd's own directory.
  if [ -d /var/lib/containerd ] && docker info --format '{{.DriverStatus}}' | grep -q 'containerd\.snapshotter'; then
    docker_root='/var/lib/containerd'
  fi
  free_docker="$(free_mb "$docker_root")" || free_docker=''
  free_backup="$(free_mb "$root/backups")" || free_backup=''
  [[ "$free_docker" =~ ^[0-9]+$ && "$free_backup" =~ ^[0-9]+$ ]] ||
    die "could not measure the free space of $docker_root and $root/backups; check it yourself and pass --skip-disk-check"
  disk_line="images need about $images_mb MB ($free_docker MB free)${other_images:+, not counting$other_images}, backup about $backup_mb MB ($free_backup MB free)"
  need_docker="$images_mb" need_backup="$backup_mb"
  # Datasets of one storage pool have different names, but share their free space.
  if [ "$(disk_of "$docker_root")" = "$(disk_of "$root/backups")" ] || [ "$free_docker" = "$free_backup" ]; then
    need_docker=$((images_mb + backup_mb)) need_backup="$need_docker"
    disk_line="$disk_line, on the same disk: about $need_docker MB together"
  fi
  if [ "$free_docker" -lt "$need_docker" ] || [ "$free_backup" -lt "$need_backup" ]; then
    die "not enough free disk space: $disk_line. Nothing was changed. Remove old images (docker image ls '$old_registry/$old_namespace/*'; keep roomote-minio and those tagged $old_version, which are still in use) or old files in $root/backups, or pass --skip-disk-check."
  fi
fi

# By name: each task has a network of its own, and is not attached to the one
# in DOCKER_WORKER_NETWORK. A name ending in -docker is the task's own daemon.
running_tasks="$(docker ps --format '{{.Names}}' | grep -cE '^roomote-worker-[0-9]+$' || true)"
if [ "$skip_backup" = 'true' ]; then
  tasks_line="$running_tasks running task container(s) will lose their connection to Roomote; finish them first"
  offline_line='a short restart'
else
  tasks_line="$running_tasks running task container(s) will be stopped; push their work first"
  offline_line='a few minutes for the backup, then a short restart'
fi

# `roomote upgrade` always sets DOCKER_WORKER_IMAGE, and MODAL_BASE_IMAGE_REF
# when it was the same image. Everything else is the operator's choice.
managed='DOCKER_WORKER_IMAGE'
[ "$(read_env_value MODAL_BASE_IMAGE_REF)" != "$old_worker_image" ] || managed='DOCKER_WORKER_IMAGE|MODAL_BASE_IMAGE_REF'
overrides="$(grep -E "^[[:space:]]*(export[[:space:]]+)?[A-Z0-9_]+=[\"']?$old_registry/$old_namespace/roomote-(app|worker|gbrain|judgment)" "$env_file" |
  cut -d= -f1 | grep -vxE "$managed" || true)"

cat <<EOF

  From     $old_repo $old_version ($old_registry/$old_namespace)
  To       $repo $version ($registry/$namespace)
  Domain   $(read_env_value ROOMOTE_APP_DOMAIN)
  Backup   $([ "$skip_backup" = 'true' ] && echo 'SKIPPED' || echo "$root/backups")
  Disk     $disk_line
  Tasks    $tasks_line

  Kept     database, files, secrets, domain, integrations
  Replaced application images, Compose file, Caddyfile, roomote command
           (copies of the old files are kept in $root/backups)
  Offline  $offline_line

EOF
[ -z "$overrides" ] || warn "these settings still name $old_registry/$old_namespace and are not changed: $(printf '%s' "$overrides" | tr '\n' ' ')"
case "$old_worker_image" in
  '' | "$old_registry/$old_namespace/roomote-worker:"*) ;;
  *) warn "DOCKER_WORKER_IMAGE is set to $old_worker_image and will be replaced by $worker_image" ;;
esac
[[ "$old_version" =~ $version_pattern ]] ||
  warn "$old_version is not a fixed release tag, so --back cannot return to it; only the backup can"
[ "$finds_updates" = 'true' ] ||
  warn "the roomote command of $version cannot find newer builds by itself; updating needs the tag of a build, and then the installer"
[ "$back" = 'true' ] || [ "$newer_schema" = 'false' ] ||
  warn "$repo $version uses database migrations that $old_version does not know.$schema_age After the switch, --back will be refused, and only $old_backup leads back, without the data written since. If $old_version is exactly one release older, --back --allow-newer-schema works as well."
# Best effort: point out hand edits, which the switch does not carry over.
for file in "$compose_file" "$caddy_file"; do
  path='deploy/compose/docker-compose.prod.yml'
  [ "$file" = "$compose_file" ] || path='deploy/caddy/Caddyfile'
  if [[ "$old_version" =~ $version_pattern ]] &&
    download "$(site_for_repo "$old_repo")" "$old_repo" "$old_version" "$path" "$stage/published" &&
    ! cmp -s "$stage/published" "$file"; then
    warn "$file differs from the file published with $old_version. Local edits are not carried over; repeat them after the switch if you need them."
  fi
done
if [ "$check" = 'true' ]; then
  log 'Check complete; nothing was changed.'
  return 0
fi
confirm 'Continue?'

# --- Download, back up -------------------------------------------------------

log 'Downloading images; the running deployment is not affected'
{ target_compose pull && docker pull "$worker_image"; } ||
  die "the download failed; nothing was changed and Roomote keeps running$back_hint"
if [ "$skip_backup" = 'false' ]; then
  # The CLI archives volumes with this image, by a tag that Compose, which pins
  # Redis by digest, does not create. Downloading it must not fail later, when
  # the services are already stopped.
  helper_images="$(grep -oE 'redis:[0-9][A-Za-z0-9._-]*' "$cli" | sort -u || true)"
  while read -r image; do
    [ -n "$image" ] || continue
    have_image "$image" || docker pull "$image" ||
      die "image $image is needed for the backup but could not be downloaded; nothing was changed"
  done <<<"$current_images
$helper_images
$old_worker_image"
fi

stamp="$(date +%F-%H%M%S)-$$" # the PID keeps two runs within a second apart
keep="$root/backups/switch-$stamp"
mkdir -m 700 "$keep"
install -m 600 "$env_file" "$keep/.env"
install -m 600 "$compose_file" "$keep/docker-compose.prod.yml"
install -m 600 "$caddy_file" "$keep/Caddyfile"
install -m 755 "$cli" "$keep/roomote"
case "$way_back" in
  '') ;;
  this) printf '%s\n' "$keep" >"$keep/way-back" ;;
  *) printf '%s\n' "$way_back" >"$keep/way-back" ;;
esac
printf '%s\n' "$keep" "$old_namespace|$old_version" "$namespace|$version" >"$stage/marker"
saved="$keep" # from here on any failure restores these files and starts them
mv "$stage/marker" "$marker"

if [ "$skip_backup" = 'false' ]; then
  bundle="$(bundle_of "$keep")"
  (umask 077 && openssl rand -base64 32 >"$bundle.passphrase.partial")
  log 'Backing up; Roomote is offline until this finishes'
  # Released CLIs, v1.25.3 included, look for the tasks in the wrong network and
  # leave them running. The controller goes first, so that it starts no new one.
  compose stop controller
  tasks="$(docker ps --format '{{.Names}}' | grep -E '^roomote-worker-[0-9]+(-docker)?$' || true)"
  if [ -n "$tasks" ]; then
    log 'Stopping the running task containers'
    printf '%s\n' "$tasks" >"$keep/stopped-tasks" # named after a failure
    # shellcheck disable=SC2086 # one word per container
    docker stop -t 30 $tasks || warn 'not every task container could be stopped'
    # shellcheck disable=SC2086
    rename_stopped_tasks "$keep" $tasks
  fi
  run_cli "$cli" backup --include-redis --passphrase-file "$bundle.passphrase.partial" --output "$bundle.partial"
  [ -s "$bundle.partial" ] || die 'the backup is empty'
  mv "$bundle.passphrase.partial" "$bundle.passphrase"
  mv "$bundle.partial" "$bundle"
  log "Backup complete: $bundle"
fi

# --- Switch ------------------------------------------------------------------

log "Switching to $repo $version$([ "$skip_backup" = 'true' ] || echo '; the upgrade takes no backup of its own, because the one above is complete')"
set_env_value ROOMOTE_REPO "$repo"
set_env_value IMAGE_REGISTRY "$registry"
set_env_value IMAGE_NAMESPACE "$namespace"
[ "$newer_schema" = 'false' ] ||
  schema_note="$version may already have applied its new database migrations, which $old_version does not know. Unless $old_version is exactly one release older, run the switch again once the cause is fixed, or return to $old_backup."
# The target's own CLI refreshes the files, migrates the database before it
# replaces a service, and waits until the new services are healthy.
# Without ROOMOTE_SWITCHING it would refuse because of the marker.
ROOMOTE_SWITCHING=true ROOMOTE_FETCH_BASE="file://$stage/site" run_cli "$target_cli" upgrade "$version" --skip-backup
# Compose does not notice a changed Caddyfile; Caddy reads it only on start.
cmp -s "$keep/Caddyfile" "$caddy_file" || compose restart caddy
install -m 755 "$target_cli" "$cli"
# `roomote rollback` stays within one distribution; --back uses this record. It
# is cleared on the way back, so that --back never moves forward again.
set_env_value ROOMOTE_PREVIOUS_VERSION ''
if [ "$back" = 'true' ]; then
  set_env_value ROOMOTE_SWITCHED_FROM ''
else
  set_env_value ROOMOTE_SWITCHED_FROM "$old_repo|$old_registry|$old_namespace|$old_version"
fi
rm -f "$marker"
saved=''
mention_tasks "$keep"

printf '\nRoomote now runs %s %s at https://%s\n\n' "$repo" "$version" "$(read_env_value ROOMOTE_APP_DOMAIN)"
if [ "$back" = 'false' ]; then
  if [ "$finds_updates" = 'true' ]; then
    printf '  Update later   sudo roomote upgrade\n'
  else
    cat <<EOF
  Update later   The roomote command of this build cannot find newer builds. Name one,
                 then update the command itself:
                 sudo roomote upgrade develop-<sha8>
                 curl -fsSL $(site_for_repo "$repo")/install.sh | sudo bash -s -- --no-setup-url
EOF
  fi
  go_back="curl -fsSL $(site_for_repo "$default_repo")/migrate.sh | sudo bash -s -- --back"
  if [ "$newer_schema" = 'false' ]; then
    printf '  Go back        %s\n' "$go_back"
  else
    cat <<EOF
  Go back        This build has a newer database schema. Only if $old_version is exactly
                 one release older:
                 $go_back --allow-newer-schema
                 Otherwise only $old_backup leads back.
EOF
  fi
fi
if [ "$skip_backup" = 'false' ]; then
  cat <<EOF
  Backup         $bundle
                 Copy it and its .passphrase file off this host.
EOF
  way_back="$(way_back_of "$keep")"
  [ -z "$schema_age" ] || echo "                 It holds the newer database schema and does not lead back to $old_version."
  [ -z "$way_back" ] || cat <<EOF
  Last resort    Return to the moment of the backup$([ -z "$schema_age" ] || echo " $(bundle_of "$way_back")"), losing everything since:
$(restore_commands "$way_back")
EOF
fi
cat <<EOF
  Clean up       Later, once you are satisfied:
                 sudo docker image ls "$old_registry/$old_namespace/roomote-*"   (remove these, but keep roomote-minio)
                 Delete switch-*, before-switch-* and replaced-* in $root/backups; they contain secrets.
EOF
}

# In braces, so that a download cut off inside this line cannot drop arguments.
{ main "$@"; exit; }
