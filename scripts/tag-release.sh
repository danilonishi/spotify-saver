#!/usr/bin/env sh
# Creates an annotated v-prefixed release tag for the version bumpver just committed.
# Called from .bumpver.toml (post_commit_hook); bumpver exports BUMPVER_NEW_VERSION.
set -eu
: "${BUMPVER_NEW_VERSION:?BUMPVER_NEW_VERSION is not set}"
git tag --annotate "v${BUMPVER_NEW_VERSION}" --message "${BUMPVER_NEW_VERSION}"
