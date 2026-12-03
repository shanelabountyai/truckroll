#!/usr/bin/env bash
# Vercel "Ignored Build Step" (D-84, D-87). Exit 0 = skip the build, exit 1 = build.
# Vercel caps the inline ignoreCommand at 256 characters, so the logic lives here.
# Usage: bash scripts/vercel-ignore.sh <dir to diff, relative to the repo root> [extra git pathspecs...]
dir="${1:-.}"; shift || true
[ "$VERCEL_ENV" = "production" ] || exit 0                          # Previews never build.
[ "$VERCEL_GIT_PREVIOUS_SHA" != "$VERCEL_GIT_COMMIT_SHA" ] || exit 1 # A Redeploy of the same commit builds.
cd "$(git rev-parse --show-toplevel)/$dir" || exit 1
git cat-file -e "${VERCEL_GIT_PREVIOUS_SHA}^{commit}" 2>/dev/null || exit 1 # Unknown previous commit: build.
git diff --quiet "$VERCEL_GIT_PREVIOUS_SHA" HEAD -- . "$@" || exit 1  # Changed files outside the exclusions: build.
exit 0
