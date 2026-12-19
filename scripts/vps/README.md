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

Pushes to `main` publish both images, then deploy. Other branches do not trigger this workflow.
A manual run on `main` can publish without deploying; deployment requires selecting the deploy
input. Both images must finish successfully before the VPS is contacted.

The deploy script downloads images, archives `data/` in `.deploy-backups/`, saves the previous
Compose file and running image IDs, and waits for container health. On a failed start it
attempts to restore the previous images and Compose configuration. The data archive is taken
while the API runs. Use an application-consistent backup when required. An image rollback does
not reverse data migrations. Check disk space and manage backup and rollback-image retention.

The script does not delete data or prune images. Inspect `.deploy-image-tag` for the last
successful release. If a rollback fails, inspect Compose logs and the saved files in
`.deploy-backups/` before retrying. Keep an independent backup of `.env` and `data/`.

## GHCR migration

The `docker-publish-vps.yml` workflow publishes separate `opengym-vps-api` and
`opengym-vps-web` packages to GHCR. Their names are separate from the author's
packages. The Docker Hub workflow remains active until the repository variable
`GHCR_DEPLOY_ENABLED` is set to `true`.

1. Merge the migration to `main` with `GHCR_DEPLOY_ENABLED` unset or false.
   The Docker Hub deployment continues. The new workflow publishes the same commit
   to GHCR without deploying.
2. Check both packages' visibility and repository access in GitHub Packages.
   Keep them private if desired. Create a classic GitHub personal access token
   with `read:packages` for the VPS user, and authorize organization SSO if required.
3. On the VPS, as the deployment user, run `docker login ghcr.io -u YOUR_GITHUB_USER`
   and enter the token at the password prompt. Verify a pull of each package using
   the full `sha-<commit>` tag from the successful workflow.
4. After the old deployment has finished, set the repository Actions variable
   `GHCR_DEPLOY_ENABLED` to `true`. Run **Publish OpenGym to GHCR and deploy VPS**
   on `main` with **deploy** checked. Subsequent pushes to `main` deploy via GHCR.
5. Verify the app, Strava and the Cloudflare tunnel. Keep Docker Hub images and
   credentials available until the migration is validated.

The deploy script accepts an optional second argument, the image prefix. Its
default remains `rodrigobrancaglion/opengym` for the Docker Hub workflow. The GHCR
workflow supplies `ghcr.io/<owner>/opengym-vps`. For manual Compose commands on
a GHCR deployment, set `OPENGYM_IMAGE_PREFIX` to that prefix and
`OPENGYM_IMAGE_TAG` to the deployed SHA tag. The script still preserves the
previous running images for rollback.

To return to Docker Hub, set `GHCR_DEPLOY_ENABLED` to false after any active
deployment finishes, then run the original workflow on `main` with **deploy**
checked. Ensure the Docker Hub images for that commit exist first.
