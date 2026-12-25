# CI/CD

<!-- Base rules from Mega. Change them only under Project Rules. -->

Read before you change a pipeline, deployment manifest, or release step.

## Workflow

- Pull or merge requests into `development` and `main`: lint, type check, and tests where
  they exist.
- A `vX.Y.Z` tag on `main`: build each image once, push it to the registry, run
  migrations, start the new version. A failed migration leaves the running
  version untouched.
- Rollback is deploying the previous tag.
- No staging environment unless Project Rules define one.

## Files

| Forge | Pipelines |
| --- | --- |
| GitHub | `.github/workflows/ci.yml`, `.github/workflows/deploy.yml` |
| GitLab | `.gitlab-ci.yml` |

Both use `deploy/compose.prod.yaml` and `.pre-commit-config.yaml`.

## Manifests

- Pin action, image, and tool versions. Never `latest`.
- Grant the least permissions, and give every job a timeout.
- Refer to secrets by name; keep their values in the forge secret store.
- Never disable or skip a check to make a pipeline pass.
- Never deploy or re-run a deployment without the user's request.

## Project Rules

- The only pipeline is `.github/workflows/ci.yml`. It runs on pull requests (the
  head commit) and on a published GitHub Release, prereleases included. A push
  without a pull request or a bare tag starts nothing.
- There is no deploy workflow, image registry, `deploy/` folder, or
  `.pre-commit-config.yaml`. Deployment files are in `infra/`.
- Deployment is manual on the VPS: `infra/scripts/release_images.py` builds the
  images from one clean commit, Compose starts them, and `verify` compares the
  running containers with the build. Commands:
  [README](../../README.md#сборка-релиза-и-проверка-запущенных-образов).
- Migrations run when the API container starts (`alembic upgrade head`), not as a
  separate step. No rollback procedure is documented or checked.
- CI has no Python lint or type check. It treats a skipped API or Compose test as
  a failure.
