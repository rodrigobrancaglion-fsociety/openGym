#!/usr/bin/env bash
# Run from the VPS project directory after uploading the new Compose file to .deploy-incoming/.
set -euo pipefail

tag="${1:-}"
if [[ ! "$tag" =~ ^sha-[0-9a-f]{40}$ ]]; then
  echo "Usage: bash scripts/vps/deploy.sh sha-<full Git commit> [image-prefix]" >&2
  exit 1
fi
# The default preserves compatibility with the Docker Hub deployment workflow.
prefix="${2:-rodrigobrancaglion/opengym}"
if [[ "$prefix" != rodrigobrancaglion/opengym && ! "$prefix" =~ ^ghcr\.io/[a-z0-9][a-z0-9-]*/opengym-vps$ ]]; then
  echo "Invalid image prefix." >&2
  exit 1
fi
export OPENGYM_IMAGE_PREFIX="$prefix"
[[ -f .env ]] || { echo "Missing VPS .env" >&2; exit 1; }
grep -q '^CLOUDFLARE_TUNNEL_TOKEN=.' .env || {
  echo "Missing CLOUDFLARE_TUNNEL_TOKEN in VPS .env" >&2
  exit 1
}
[[ -f .deploy-incoming/docker-compose.vps.yml ]] || { echo "Missing incoming Compose file" >&2; exit 1; }
if ! mkdir .deploy-lock 2>/dev/null; then
  echo "Another deployment is running, or .deploy-lock needs inspection." >&2
  exit 1
fi
backup_tmp=""
cleanup() {
  [[ -z "$backup_tmp" ]] || rm -f "$backup_tmp"
  rmdir .deploy-lock
}
trap cleanup EXIT

compose() { docker compose --project-directory "$PWD" -f "$1" "${@:2}"; }
export OPENGYM_IMAGE_TAG="$tag"
stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
umask 077
mkdir -p .deploy-backups
previous_tag="$(cat .deploy-image-tag 2>/dev/null || true)"
old_compose=no
if [[ -f docker-compose.vps.yml ]]; then
  cp docker-compose.vps.yml ".deploy-backups/compose-$stamp.yml"
  old_compose=yes
fi
# Retain the actual running image IDs, including on the first migration from GHCR.
for service in api web; do
  if [[ "$old_compose" == yes ]]; then
    cid="$(compose docker-compose.vps.yml ps -q "$service" 2>/dev/null || true)"
    if [[ -n "$cid" ]]; then
      image="$(docker inspect --format '{{.Image}}' "$cid")"
      if ! docker image inspect "$image" >/dev/null 2>&1; then
        # Containerd may report a config digest that cannot be tagged. Verify
        # the running platform manifest against the local image reference.
        ref="$(docker inspect --format '{{.Config.Image}}' "$cid")"
        manifest="$(docker inspect --format '{{.ImageManifestDescriptor.Digest}}' "$cid")"
        platform="$(docker inspect --format '{{.ImageManifestDescriptor.Platform.OS}}/{{.ImageManifestDescriptor.Platform.Architecture}}' "$cid")"
        candidate="$(docker image inspect --platform "$platform" --format '{{.Id}}' "$ref")"
        if [[ -z "$manifest" || "$candidate" != "$manifest" ]]; then
          echo "Cannot verify the running $service image for rollback." >&2
          exit 1
        fi
        image="$ref"
      fi
      docker tag "$image" "opengym-rollback-${service}:$stamp"
    fi
  fi
done

# Fetch before touching the running services.
compose .deploy-incoming/docker-compose.vps.yml pull
if [[ -d data ]]; then
  backup_tmp=".deploy-backups/data-$stamp.tar.gz.tmp"
  # The API may create root-owned files in data/. Stream the archive so the
  # deployment user owns the private backup without changing data permissions.
  if sudo -n true 2>/dev/null; then
    sudo -n tar -C "$PWD" -czf - data > "$backup_tmp"
  else
    tar -C "$PWD" -czf - data > "$backup_tmp"
  fi
  mv "$backup_tmp" ".deploy-backups/data-$stamp.tar.gz"
  backup_tmp=""
fi
cp .deploy-incoming/docker-compose.vps.yml docker-compose.vps.yml
if compose docker-compose.vps.yml up -d --no-build --pull never --wait --wait-timeout 180; then
  printf '%s\n' "$tag" > .deploy-image-tag
  echo "Deployed $tag"
else
  echo "Deployment failed; attempting to restore previous containers." >&2
  if [[ "$old_compose" == yes ]]; then
    cp ".deploy-backups/compose-$stamp.yml" docker-compose.vps.yml
    override=".deploy-backups/rollback-$stamp.yml"
    printf 'services:\n' > "$override"
    for service in api web; do
      if docker image inspect "opengym-rollback-${service}:$stamp" >/dev/null 2>&1; then
        printf '  %s:\n    image: opengym-rollback-%s:%s\n' "$service" "$service" "$stamp" >> "$override"
      fi
    done
    export OPENGYM_IMAGE_TAG="${previous_tag:-latest}"
    docker compose -f docker-compose.vps.yml -f "$override" up -d --no-build --pull never --wait --wait-timeout 180 || echo "Rollback needs manual attention." >&2
  else
    echo "No previous Compose file available for rollback." >&2
  fi
  exit 1
fi
