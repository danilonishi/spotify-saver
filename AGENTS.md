## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues via `gh`. See `docs/agents/issue-tracker.md`.

### Domain docs

This repository uses the single-context domain-doc layout. See `docs/agents/domain.md`.

## Releases and dev builds

- Version bump: `bumpver update --tag-num` (add `--allow-dirty` only if unrelated files are modified). It updates `pyproject.toml`, `spotifysaver/__init__.py`, and `.bumpver.toml`, commits, and runs `scripts/tag-release.sh` to create the `v`-prefixed tag. bumpver never pushes.
- Tags must start with `v` to trigger the `v*` release workflow (`docker-build.yml`, multi-arch, sets `latest`).
- Dev image: run `dev-docker-build.yml` manually (`workflow_dispatch`) from the `dev` branch. It builds `linux/amd64` and publishes `dev` and `sha-` tags only, never `latest`.
- Annotated tags need a committer identity. Pass it with `-c user.name=... -c user.email=...` if none is configured.
- Do not reuse version `0.7.5.post5`; it belongs to a scrapped release on the `sso-auth-fix` branch.
- After changing dependencies in `pyproject.toml`, regenerate `poetry.lock`.
