#!/usr/bin/env bash
#
# Builds the GitHub Pages installer site for the newest develop build whose
# images anyone can pull. /install.sh, /latest-version and /raw/<version>/ are
# the paths of deploy/get-roomote; /migrate.sh and the landing page are added.
#
# Usage: build-site.sh <owner/name> <site-url> <output-dir>
# Needs the recent history of develop in the current checkout. The output
# directory must be empty or absent.
#
# SITE_REF        branch to search (default: origin/develop)
# SITE_FILES_REF  serve this ref's files under the selected tag; only for
#                 rehearsing unmerged scripts with already published images
set -euo pipefail

fail() {
  printf '::error::%s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 3 ] || fail 'usage: build-site.sh <owner/name> <site-url> <output-dir>'
repository="$1"
site_url="${2%/}"
output="$3"
site_ref="${SITE_REF:-origin/develop}"

[[ "$repository" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9._-]+$ ]] ||
  fail "Not an <owner>/<name> repository: $repository"
# The page tells people to pipe this address into a root shell.
[[ "$site_url" =~ ^(https://[A-Za-z0-9.-]+|http://127\.0\.0\.1)(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$ ]] ||
  fail "Not a plain https site address: $site_url. With a custom domain, turn on Enforce HTTPS in the Pages settings."
if [ -e "$output" ]; then
  [ -d "$output" ] && [ -z "$(ls -A "$output")" ] || fail "$output is not empty"
fi
git rev-parse --verify --quiet "$site_ref^{commit}" >/dev/null ||
  fail "$site_ref is not a commit of this checkout"

namespace="$(printf '%s' "${repository%%/*}" | tr '[:upper:]' '[:lower:]')"
images=(roomote-app roomote-worker roomote-gbrain roomote-judgment)
declare -A tokens

# Deliberately anonymous: a host without a registry login must be able to pull.
for image in "${images[@]}"; do
  tokens[$image]="$(curl -fsS --retry 3 --max-time 30 \
    "https://ghcr.io/token?scope=repository:$namespace/$image:pull" |
    jq -er .token)" ||
    fail "ghcr.io/$namespace/$image cannot be pulled without a login. If it is private, change its visibility in the package settings. Then run this workflow again."
done

is_published() {
  local tag="$1" image status
  for image in "${images[@]}"; do
    status="$(curl -sS --retry 3 --max-time 30 -o /dev/null -w '%{http_code}' --head \
      -H "Authorization: Bearer ${tokens[$image]}" \
      -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
      "https://ghcr.io/v2/$namespace/$image/manifests/$tag")" || true
    case "$status" in
      200) ;;
      404) return 1 ;;
      *) fail "ghcr.io answered $status for $namespace/$image:$tag. Run this workflow again later." ;;
    esac
  done
}

# Newest first. Earlier builds stay on the site so that `roomote rollback` and
# an explicit `roomote upgrade develop-<sha8>` find files that match the image.
builds=()
while read -r candidate; do
  if is_published "develop-${candidate:0:8}"; then
    builds+=("$candidate")
    [ "${#builds[@]}" -lt 5 ] || break
  fi
done < <(git rev-list --first-parent --max-count=50 "$site_ref")
[ "${#builds[@]}" -gt 0 ] || fail 'None of the newest 50 develop commits has all four images published.'
commit="${builds[0]}"
version="develop-${commit:0:8}"
files_ref="${SITE_FILES_REF:-$commit}"
for path in deploy/install.sh deploy/migrate.sh deploy/pages/index.html; do
  git cat-file -e "$files_ref:$path" 2>/dev/null ||
    fail "$version predates the installer site (no $path). This workflow runs by itself once Publish GHCR Images has finished for a newer commit."
done

mkdir -p "$output"
for build in "${builds[@]}"; do
  ref="$build"
  [ "$build" != "$commit" ] || ref="$files_ref"
  for path in deploy/host/roomote deploy/compose/docker-compose.prod.yml \
    deploy/caddy/Caddyfile packages/db/drizzle/meta/_journal.json; do
    target="$output/raw/develop-${build:0:8}/$path"
    mkdir -p "$(dirname "$target")"
    git show "$ref:$path" >"$target"
  done
done
for script in install.sh migrate.sh; do
  git show "$files_ref:deploy/$script" >"$output/$script"
done
printf '%s\n' "$version" >"$output/latest-version"
git show "$files_ref:deploy/pages/index.html" |
  sed -e "s|@SITE_URL@|$site_url|g" -e "s|@REPOSITORY@|$repository|g" \
    -e "s|@VERSION@|$version|g" -e "s|@COMMIT@|$commit|g" >"$output/index.html"
printf 'Built %s for %s, with files for %s build(s)\n' "$version" "$site_url" "${#builds[@]}"
