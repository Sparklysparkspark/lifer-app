#!/usr/bin/env bash
# Publishes a tag's draft release with every platform built so far: merges the platforms' partial
# update manifests (latest-<platform>.json, which each release.yml desktop leg attaches beside its
# installers) into the updater's latest.json, and Beaver's into latest-beaver.json, attaches
# SHA256SUMS and makes the release public.
# Running it again after another platform is attached adds that platform. release.yml runs it when
# its builds finish; the Publish release workflow runs it by hand when one platform is stuck.
#   scripts/publish-release.sh v1.2.3
set -euo pipefail
tag="${1:-}"
if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
  echo "::error::Not a release tag: '$tag'" >&2
  exit 1
fi
work="$(mktemp -d)"
gh release download "$tag" --pattern 'latest-*.json' --dir "$work/manifests"
version="${tag#v}"
node scripts/extract-changelog-section.mjs "${version%%-dryrun*}" > "$work/notes.md"
node apps/desktop/scripts/merge-update-manifests.js "$work/manifests" "$work/latest.json" "$work/notes.md"
gh release upload "$tag" "$work/latest.json" --clobber
# Beaver's feed, from its own partials (Beaver-latest-<platform>.json), when its builds attached any.
assets="$(gh release view "$tag" --json assets --jq '.assets[].name')"
if grep -q '^Beaver-latest-' <<<"$assets"; then
  gh release download "$tag" --pattern 'Beaver-latest-*.json' --dir "$work/beaver-manifests"
  node apps/desktop/scripts/merge-update-manifests.js "$work/beaver-manifests" "$work/latest-beaver.json" "$work/notes.md"
  gh release upload "$tag" "$work/latest-beaver.json" --clobber
fi
# Checksums for every file, so a download can be verified against the release.
mkdir -p "$work/assets"
gh release download "$tag" --dir "$work/assets" --skip-existing
(cd "$work/assets" && rm -f SHA256SUMS && sha256sum -- * > "$work/SHA256SUMS")
gh release upload "$tag" "$work/SHA256SUMS" --clobber
case "$tag" in
  *-dryrun*)
    echo "Dry run: $tag stays a draft"
    exit 0
    ;;
  *-*) gh release edit "$tag" --draft=false --prerelease --latest=false ;;
  *) gh release edit "$tag" --draft=false --latest ;;
esac
# GitHub starts no workflow for a release its own token published, so the site's download page is
# rebuilt from here. The release is already public: a failure only warns.
gh workflow run docs.yml --ref main || echo "::warning::Couldn't rebuild the site. Run the Docs workflow by hand."
