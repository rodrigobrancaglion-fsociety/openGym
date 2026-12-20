# VPS deployment

GitHub Actions builds API and Web and publishes `opengym-vps-api` and
`opengym-vps-web` to GHCR. Both images use the full Git SHA tag.
The optional MCP service keeps its upstream GHCR image.

## Setup

1. Configure the GitHub `vps` environment with `VPS_HOST`, `VPS_USER`,
   `VPS_SSH_KEY`, `VPS_HOST_KEY` and optionally `VPS_PORT` (default 22).
   The host key must be a verified known_hosts entry for the host and port.
2. On the VPS, install Docker Compose and log in as the SSH deployment user
   to GHCR using a GitHub token with `read:packages` if the packages are private.
   Keep credentials outside Git.
3. The deployment directory is `$HOME/opengym`. Keep the existing `.env`,
   `data/`, and Cloudflare token there. The SSH user needs permission to use
   Docker and write this directory. The script uses noninteractive sudo to
   read root-owned data for the backup when available.

## Operation

The `docker-publish-vps.yml` workflow publishes both images and deploys after
a push to `main`. A manual run on `main` can publish without deploying.
Select the deploy input to deploy manually. Both images must finish
successfully before the VPS is contacted.

The deploy script downloads images, archives `data/` in `.deploy-backups/`, saves the previous
Compose file and running image IDs, and waits for container health. On a failed start it
attempts to restore the previous images and Compose configuration. The data archive is taken
while the API runs. Use an application-consistent backup when required. An image rollback does
not reverse data migrations. Check disk space and manage backup and rollback-image retention.

The script does not delete data or prune images. Inspect `.deploy-image-tag` for the last
successful release. If a rollback fails, inspect Compose logs and the saved files in
`.deploy-backups/` before retrying. Keep an independent backup of `.env` and `data/`.

For manual Compose commands on a GHCR deployment, set
`OPENGYM_IMAGE_PREFIX=ghcr.io/<owner>/opengym-vps` and
`OPENGYM_IMAGE_TAG` to the deployed SHA tag. The workflow supplies both
values when calling the deploy script.
