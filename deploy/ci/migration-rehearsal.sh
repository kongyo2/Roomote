#!/usr/bin/env bash
#
# Installs upstream's v1.25.3 on this machine, moves it to this repository's
# newest published build with deploy/migrate.sh, and moves it back. Everything
# is real: the installer, systemd, Docker, the images, sudo and a terminal.
#
# Usage: sudo bash deploy/ci/migration-rehearsal.sh --disposable-host <owner/name>
#
# ONLY FOR A MACHINE THAT IS THROWN AWAY AFTERWARDS. It takes over /opt/roomote,
# ports 80 and 443 and the systemd unit, and cleans nothing up. Needs the recent
# history of develop in the checkout, about 40 GB of free disk and no secrets.
#
# SITE_FILES_REF  serve this ref's scripts and deployment files with the newest
#                 published images; without it, the newest build's own files
set -euo pipefail

upstream_repo='RooCodeInc/Roomote'
upstream_version='v1.25.3'
upstream_raw="https://raw.githubusercontent.com/$upstream_repo/$upstream_version"
# A tag can move, and this file runs as root.
upstream_installer_sha256='f300aa0e4afd8a0aa4e56c48003450a3392f1605da6b72d73d557b2d80338ec7'
domain='roomote.test'
site='http://127.0.0.1:8099'
root='/opt/roomote'
cli='/usr/local/bin/roomote'
unit='roomote-compose.service'
app_services='web api controller bullmq preview-proxy'
# Everything that a switch may change in .env.
switched_keys='ROOMOTE_REPO|ROOMOTE_VERSION|ROOMOTE_PREVIOUS_VERSION|ROOMOTE_SWITCHED_FROM|IMAGE_REGISTRY|IMAGE_NAMESPACE|DOCKER_WORKER_IMAGE|MODAL_BASE_IMAGE_REF'

fail() {
  printf '::error::%s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 2 ] && [ "$1" = '--disposable-host' ] ||
  fail 'usage: migration-rehearsal.sh --disposable-host <owner/name>. It takes over the whole machine; run it only on one that is thrown away afterwards.'
repository="$2"
[[ "$repository" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9._-]+$ ]] || fail "Not an <owner>/<name> repository: $repository"
namespace="$(printf '%s' "${repository%%/*}" | tr '[:upper:]' '[:lower:]')"
[ "$(id -u)" -eq 0 ] || fail 'run with sudo'
for command in docker curl git jq python3 script sudo sha256sum systemctl; do
  command -v "$command" >/dev/null || fail "$command is required"
done

# --- Refuse a machine that is in use -----------------------------------------

for path in "$root" "$cli" "/etc/systemd/system/$unit"; do
  [ ! -e "$path" ] && [ ! -L "$path" ] || fail "$path exists; this is not a clean machine. Nothing was changed."
done
# A failing docker must not look like an empty answer.
containers="$(docker ps -aq --filter label=com.docker.compose.project=roomote)" || fail 'Docker does not answer'
volumes="$(docker volume ls -q --filter name=roomote_)" || fail 'Docker does not answer'
[ -z "$containers$volumes" ] || fail 'Roomote containers or volumes exist; this is not a clean machine. Nothing was changed.'
[ -d /run/systemd/system ] || fail 'systemd does not run here'

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
work="$(mktemp -d)" # mode 700; holds copies of .env
site_pid=''
in_step='false'
compose() { docker compose --env-file "$root/.env" -f "$root/docker-compose.prod.yml" "$@"; }
finish() {
  local status="$?"
  trap - EXIT
  set +e
  if [ "$status" -ne 0 ]; then
    [ "$in_step" = 'false' ] || echo '::endgroup::'
    printf '::group::State after the failure\n' >&2
    df -h / >&2
    ls -la "$root" "$root/backups" >&2
    compose ps --all >&2
    compose logs --no-color --tail 80 >&2
    tail -n 40 "$root"/backups/switch-*/{recovery,failed-release}.log >&2
    printf '::endgroup::\n' >&2
  fi
  [ -z "$site_pid" ] || kill "$site_pid"
  rm -rf "$work"
  exit "$status"
}
trap finish EXIT

step() {
  [ "$in_step" = 'false' ] || echo '::endgroup::'
  in_step='true'
  printf '::group::%s %s\n' "$(date +%T)" "$*"
  df -h / | awk 'NR == 2 { print "disk: " $3 " used, " $4 " free" }'
}

# --- Checks ------------------------------------------------------------------

env_value() { sed -n "s/^$1=//p" "$root/.env"; }
# Never prints .env: a difference is reported by name only.
env_except() { # <key|key|...> <file>
  grep -vE "^($1)=" "$2" | sort
}
files_hash() { sha256sum "$root/.env" "$root/docker-compose.prod.yml" "$root/caddy/Caddyfile" "$cli"; }
running_containers() {
  docker ps --no-trunc --filter label=com.docker.compose.project=roomote --format '{{.ID}}' |
    sort | xargs docker inspect --format '{{.Id}} {{.State.StartedAt}}'
}
sql() { compose exec -T postgres psql -U postgres -d roomote -v ON_ERROR_STOP=1 -Atqc "$1" </dev/null; }
# The alias lives in the container, which a switch or a restart may replace.
object_storage() { # <mc command>
  # shellcheck disable=SC2016 # expanded inside the container
  compose exec -T minio sh -euc 'mc alias set probe http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
'"$1" </dev/null
}

check_release() { # <namespace> <version>
  local service container state expected actual path attempt
  for service in $app_services; do
    container="$(compose ps -q "$service")"
    [ -n "$container" ] || fail "$service does not run"
    state="$(docker inspect --format '{{.Config.Image}} {{.State.Status}} {{.State.Health.Status}}' "$container")"
    expected="ghcr.io/$1/roomote-app:$2 running healthy"
    [ "$state" = "$expected" ] || fail "$service is '$state', expected '$expected'"
  done
  [ "$(env_value DOCKER_WORKER_IMAGE)" = "ghcr.io/$1/roomote-worker:$2" ] || fail 'DOCKER_WORKER_IMAGE does not match the release'

  # Through Caddy, trusting only the certificate authority of the first install.
  for path in /health /_roomote-api/health/liveness; do
    for attempt in $(seq 1 20); do
      curl -fsS --noproxy '*' --max-time 10 --cacert "$work/ca.crt" \
        --resolve "$domain:443:127.0.0.1" "https://$domain$path" >/dev/null && break
      [ "$attempt" -lt 20 ] || fail "https://$domain$path does not answer"
      sleep 3
    done
  done

  actual="$(sql 'select value from public.migration_rehearsal')"
  [ "$actual" = 'kept-row' ] || fail 'the database row is gone'
  actual="$(object_storage 'mc cat probe/roomote-artifacts/migration-rehearsal.txt')"
  [ "$actual" = 'kept-object' ] || fail 'the stored file is gone'
  actual="$(compose exec -T redis redis-cli get migration:rehearsal </dev/null)"
  [ "$actual" = 'kept-key' ] || fail 'the Redis key is gone'

  env_except "$switched_keys" "$work/original/.env" >"$work/expected"
  env_except "$switched_keys" "$root/.env" >"$work/actual"
  cmp -s "$work/expected" "$work/actual" ||
    fail "settings that do not belong to the switch changed: $(comm -3 "$work/expected" "$work/actual" | tr -d '\t' | cut -d= -f1 | sort -u | paste -sd' ' -)"
  [ "$(stat -c '%a %U' "$root/.env")" = '600 root' ] || fail '.env is readable by others'
  systemctl is-enabled --quiet "$unit" || fail "$unit does not start at boot"
  [ -z "$(find "$root/backups" \( -name '.*-staging.*' -o -name '*.partial' -o -name .switch-in-progress \))" ] ||
    fail "a finished run left temporary files in $root/backups"
  echo "ok: $1 $2 is healthy with its data and settings"
}

# The output goes to a file as well, and the status is kept.
expect_failure() { # <text that the output must contain> <command...>
  local text="$1"
  shift
  if "$@" 2>&1 | tee "$work/output"; then fail "this must fail, but did not: $*"; fi
  grep -qF -- "$text" "$work/output" || fail "the failure does not say '$text'"
}
unchanged() { # <command...>
  local files running
  files="$(files_hash)" running="$(running_containers)"
  "$@"
  [ "$(files_hash)" = "$files" ] || fail 'a deployment file changed'
  [ "$(running_containers)" = "$running" ] || fail 'a container was restarted or replaced'
  echo 'ok: nothing was changed'
}

# The documented form, except for where the files come from. The local site has
# no upstream files, so that those come from GitHub at the tag: this check must
# not depend on upstream's own endpoint.
migrate() {
  curl -fsSL "$site/migrate.sh" | sudo ROOMOTE_FETCH_BASE="$site" bash -s -- "$@"
}

# --- The site ----------------------------------------------------------------

step 'Build and serve the installer site'
docker version --format 'Docker {{.Server.Version}}'
docker compose version
# HEAD covers both a branch and the merge commit of a pull request: develop is
# in their first-parent history.
(cd "$repo_root" && SITE_REF=HEAD SITE_FILES_REF="${SITE_FILES_REF:-}" \
  bash deploy/pages/build-site.sh "$repository" "$site" "$work/site")
fork_version="$(cat "$work/site/latest-version")"
fork_files="$work/site/raw/$fork_version"
python3 -m http.server 8099 --bind 127.0.0.1 --directory "$work/site" >"$work/site.log" 2>&1 &
site_pid="$!"
[ "$(curl -fs --noproxy '*' --retry 10 --retry-connrefused --retry-delay 1 "$site/latest-version")" = "$fork_version" ] ||
  fail "$site does not serve the site that was just built"

# --- Upstream's release, as it was installed ---------------------------------

step "Install $upstream_repo $upstream_version"
curl -fsSL --retry 3 "$upstream_raw/deploy/install.sh" -o "$work/install.sh"
printf '%s  %s\n' "$upstream_installer_sha256" "$work/install.sh" | sha256sum --check --strict
ROOMOTE_FETCH_BASE="$site" bash "$work/install.sh" --version "$upstream_version" \
  --domain "$domain" --tls-mode internal --no-setup-url </dev/null
docker pull --quiet "ghcr.io/roocodeinc/roomote-worker:$upstream_version"

step 'Add settings and data of an operator'
printf '%s\n' 'R_ALLOWED_EMAILS=admin@example.com' 'ROOMOTE_PREVIOUS_VERSION=v1.25.2' >>"$root/.env"
# The installer only enables the unit. Started, it is as after the first reboot.
systemctl start "$unit"
sql "create table public.migration_rehearsal (value text); insert into public.migration_rehearsal values ('kept-row')"
object_storage 'printf kept-object | mc pipe --quiet probe/roomote-artifacts/migration-rehearsal.txt'
compose exec -T redis redis-cli set migration:rehearsal kept-key </dev/null
for _attempt in $(seq 1 20); do # Caddy creates it while it starts
  compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt </dev/null >"$work/ca.crt" && break
  sleep 1
done
mkdir "$work/original"
cp "$root/.env" "$root/docker-compose.prod.yml" "$root/caddy/Caddyfile" "$cli" "$work/original/"
check_release roocodeinc "$upstream_version"

# --- Runs that must leave the old release alone ------------------------------

step 'Show the plan only'
unchanged migrate --repo "$repository" --check

step 'Refuse a build that does not exist'
unchanged expect_failure 'nothing was changed' migrate --repo "$repository" --version develop-00000000 --yes

step 'Return to the old release when the database migration fails'
served="$fork_files/deploy/compose/docker-compose.prod.yml"
cp "$served" "$work/compose.good"
sed -i "s/^    command: \['db-migrate'\]\$/    command: ['rehearsed-failure']/" "$served"
! cmp -s "$served" "$work/compose.good" || fail 'the Compose file has no db-migrate command to break'
before="$(files_hash)"
expect_failure "$upstream_repo $upstream_version is running again" migrate --repo "$repository" --yes
grep -qF "unknown service 'rehearsed-failure'" "$work/output" || fail 'the switch failed for another reason than the rehearsed one'
cp "$work/compose.good" "$served"
[ "$(files_hash)" = "$before" ] || fail 'the old files were not restored'
check_release roocodeinc "$upstream_version"

# --- The switch --------------------------------------------------------------

step "Switch to $repository $fork_version, answering the question on a terminal"
# In place of a running task, outside the Compose networks like a real one.
docker run -d --init --name roomote-worker-999999999 --network none \
  --entrypoint sleep "$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q redis)")" 3600 >/dev/null
printf 'y\n' | script -qec "curl -fsSL '$site/migrate.sh' | sudo ROOMOTE_FETCH_BASE='$site' bash -s -- --repo '$repository'" /dev/null
check_fork() {
  check_release "$namespace" "$fork_version"
  [ "$(env_value ROOMOTE_SWITCHED_FROM)" = "$upstream_repo|ghcr.io|roocodeinc|$upstream_version" ] || fail 'the way back is not recorded'
  cmp "$fork_files/deploy/host/roomote" "$cli"
  cmp "$fork_files/deploy/compose/docker-compose.prod.yml" "$root/docker-compose.prod.yml"
  cmp "$fork_files/deploy/caddy/Caddyfile" "$root/caddy/Caddyfile"
}
check_fork
[ -z "$(docker ps -q --filter name=roomote-worker-999999999)" ] || fail 'the running task container was not stopped for the backup'
# Under this other name Roomote does not remove the work in it.
stopped="$(docker ps -aq --filter status=exited --filter 'name=^roomote-worker-999999999-stopped-')"
[ -n "$stopped" ] || fail 'the stopped task container was not kept'
docker rm "$stopped" >/dev/null

step 'Stop and start through systemd, as a reboot does'
before="$(running_containers)"
systemctl restart "$unit"
[ -z "$(comm -12 <(sort <<<"$before") <(running_containers | sort))" ] || fail "$unit did not replace the containers"
check_fork

step 'Daily commands'
ROOMOTE_FETCH_BASE="$site" roomote upgrade 2>&1 </dev/null | tee "$work/output"
grep -qF "Upgrade to $fork_version complete" "$work/output" || fail 'roomote upgrade did not resolve the newest build'
check_fork
unchanged expect_failure 'migrate.sh | sudo bash -s -- --back' roomote rollback

# --- The way back ------------------------------------------------------------

step "Return to $upstream_repo $upstream_version"
applied="$(sql 'select max(created_at) from drizzle.__drizzle_migrations')"
curl -fsSL --retry 3 "$upstream_raw/packages/db/drizzle/meta/_journal.json" -o "$work/journal.json"
if ! jq -e --argjson applied "$applied" 'any(.entries[]; .when == $applied)' "$work/journal.json" >/dev/null; then
  # Once this repository has migrations of its own, only a restore leads back.
  unchanged expect_failure 'the database is newer than' migrate --back --yes
  echo "::notice::$fork_version has database migrations that $upstream_version does not know; the way back was refused, as it must be."
  way_back=''
else
  migrate --back --yes
  check_release roocodeinc "$upstream_version"
  cmp "$work/original/roomote" "$cli"
  cmp "$work/original/docker-compose.prod.yml" "$root/docker-compose.prod.yml"
  cmp "$work/original/Caddyfile" "$root/caddy/Caddyfile"
  records='ROOMOTE_PREVIOUS_VERSION|ROOMOTE_SWITCHED_FROM'
  cmp -s <(env_except "$records" "$work/original/.env") <(env_except "$records" "$root/.env") ||
    fail '.env does not name the old release again'
  unchanged expect_failure 'no earlier switch is recorded' migrate --back --yes
  way_back=' and back'
fi

step 'Sizes, for the disk estimate in deploy/migrate.sh'
docker image ls --format 'table {{.Repository}}\t{{.Tag}}\t{{.Size}}'
docker system df
du -sh "$root/backups"
echo '::endgroup::'
echo "$upstream_version -> $fork_version$way_back: passed"
