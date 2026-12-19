# VPS deployment

GitHub Actions builds API and Web and publishes them to the Docker Hub repositories
`rodrigobrancaglion/opengym-api` and `rodrigobrancaglion/opengym-web`. The two images share a
full Git SHA tag. The VPS pulls that tag and recreates containers without building source code.
The optional MCP service keeps its upstream GHCR image.

## Setup

1. Create the Docker Hub repositories. Keep `opengym-api` private; `opengym-web` may be public.
2. In GitHub Actions secrets set `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (Repo Read & Write).
3. Configure the GitHub `vps` environment with `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`,
   `VPS_HOST_KEY` and optionally `VPS_PORT` (default 22). The host key must be a verified
   known_hosts entry for the host and port. Verify its fingerprint with the VPS administrator.
4. On the VPS install Docker Compose and log in as the SSH deployment user using a separate
   Docker Hub token with Repo Read-only. Run `docker login -u rodrigobrancaglion` interactively
   and enter that token. Keep credentials outside Git.
5. The deployment directory is `$HOME/opengym`. Keep the existing `.env`, `data/`, and
   Cloudflare token there. The SSH user needs permission to use Docker and write this directory. If data files are root-owned, the script uses noninteractive sudo to read them for the backup.

## Operation

Pushes to `feature/deployment` build without publishing. Pushes to `main` publish both
images, then deploy. A manual run can publish without deploying. Manual deployment is
restricted to `main` and requires selecting the deploy input. Both images must finish
successfully before the VPS is contacted.

The deploy script downloads images, archives `data/` in `.deploy-backups/`, saves the previous
Compose file and running image IDs, and waits for container health. On a failed start it
attempts to restore the previous images and Compose configuration. The data archive is taken
while the API runs. Use an application-consistent backup when required. An image rollback does
not reverse data migrations. Check disk space and manage backup and rollback-image retention.

The script does not delete data or prune images. Inspect `.deploy-image-tag` for the last
successful release. If a rollback fails, inspect Compose logs and the saved files in
`.deploy-backups/` before retrying. Keep an independent backup of `.env` and `data/`.
