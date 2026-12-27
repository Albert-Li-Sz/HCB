#!/usr/bin/env bash
# Only the registry may vary. Keep the manifest (including all platforms)
# identical for the integration tests and the published Relay.
set -euo pipefail
case "$1" in
  mongo) image=mongo:8.0@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c ;;
  fedora) image=fedora:43@sha256:f01112b9a1f1d0504ad962d9adfa401425033f8ab067e0a821904ebdde5b8ca5 ;;
  debian) image=debian:13-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 ;;
  golang) image=golang:1.25-alpine@sha256:1ae0735f00daffa3aaf1363a5184c0d2dc55c78e3db4ec70241cdac97bf84b59 ;;
  alpine) image=alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f ;;
  *) echo "Unknown CI image: $1" >&2; exit 2 ;;
esac

# For multi-platform builds, let BuildKit fetch the correct platform for each
# stage. For docker run, pull the layers now so a quota error can fall back.
case "$1" in
  golang|alpine) fetch=(docker buildx imagetools inspect) ;;
  *) fetch=(docker pull) ;;
esac
for registry in mirror.gcr.io public.ecr.aws/docker docker.io; do
  ref="$registry/library/$image"
  if "${fetch[@]}" "$ref" >&2; then
    printf '%s\n' "$ref"
    exit 0
  fi
done
echo "No registry could supply $image" >&2
exit 1
