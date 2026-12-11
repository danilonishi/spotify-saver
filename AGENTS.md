## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues via `gh`. See `docs/agents/issue-tracker.md`.

### Domain docs

This repository uses the single-context domain-doc layout. See `docs/agents/domain.md`.

## Releases and dev builds

- Version bump: `bumpver update --tag-num` (add `--allow-dirty` only if unrelated files are modified). It updates `pyproject.toml`, `spotifysaver/__init__.py`, and `.bumpver.toml`, commits, and runs `scripts/tag-release.sh` to create the `v`-prefixed tag. bumpver never pushes.
- Tags must start with `v` to trigger the `v*` release workflow (`docker-build.yml`, multi-arch, sets `latest`).
- Dev image: run `dev-docker-build.yml` manually (`workflow_dispatch`) with `--ref dev`. It builds `linux/amd64` and publishes `dev` and `sha-` tags only, never `latest`.
- GitHub only registers `workflow_dispatch` workflows from the default branch (`main`). `dev-docker-build.yml` must stay on `main` (identical to `dev`) or the trigger returns 404.
- `gh` defaults to the upstream repo (`gabrielbaute/spotify-saver`). Always pass `-R danilonishi/spotify-saver`, e.g. `gh workflow run dev-docker-build.yml --ref dev -R danilonishi/spotify-saver`.
- Server test: set `IMAGE_TAG=dev` in `.env` and run `docker compose -f docker-compose.yml -f docker-compose.caddy.yml pull && ... up -d`. Do not edit `docker-compose.yml`.
- Annotated tags need a committer identity. Pass it with `-c user.name=... -c user.email=...` if none is configured.
- Do not reuse version `0.7.5.post5`; it belongs to a scrapped release on the `sso-auth-fix` branch.
- After changing dependencies in `pyproject.toml`, regenerate `poetry.lock`. `requirements.txt` is used by the Docker build and must resolve (`.venv/bin/python -m pip install --dry-run -r requirements.txt`); a bad pin fails the image build.
