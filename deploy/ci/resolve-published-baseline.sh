#!/usr/bin/env bash
#
# Prints the upgrade baseline tag when every named image is published under it,
# and an empty line when one is not, so a repository that has not published
# images yet can still run its first publish. Other registry errors fail.
#
# Usage: resolve-published-baseline.sh <registry/namespace> <tag> <image>...
set -euo pipefail

image_prefix="$1"
baseline="$2"
shift 2

for image in "$@"; do
  [ -n "$baseline" ] || break
  reference="$image_prefix/$image:$baseline"
  if ! error="$(docker manifest inspect "$reference" 2>&1 >/dev/null)"; then
    # Workflow commands are also read from stderr; stdout carries the result.
    case "$error" in
      *'manifest unknown'* | *'no such manifest'* | *'name unknown'* | *': not found'*)
        printf '::warning::%s is not published; skipping upgrade validation.\n' "$reference" >&2
        ;;
      *denied* | *unauthorized*)
        # GHCR gives the same answer for a package that does not exist.
        printf '::warning::The registry denied access to %s; skipping upgrade validation. This is expected only before the first publish. Afterwards, grant this repository read access in the package settings.\n' "$reference" >&2
        ;;
      *)
        printf '%s\n' "$error" >&2
        exit 1
        ;;
    esac
    baseline=''
  fi
done

printf '%s\n' "$baseline"
