# Videocut

Tauri 2 app (Rust + Vite/TypeScript). Run it with `npm run tauri dev`; tests with `npm test`; type-check/build with `npm run build`.

## Branching

- Always work from `dev`, never commit directly to `master`.
- Ideally do each change on a `feature/…`, `bugfix/…` (etc.) branch cut from `dev`, and merge it back into `dev`.
- `master` is the release branch: every merge request into `master` produces a release.

## After every change

At the end of your part of the conversation, if you changed the app, rerun it (`npm run tauri dev`) so the user can see the result.

## Releasing (merge into `master`)

Before opening or merging a PR into `master`:

1. Decide the version bump (semver):
   - **major**: breaking change (e.g. incompatible settings or behavior change)
   - **minor**: new feature or capability
   - **patch**: bug fix, UI tweak, performance or internal change
2. Bump the version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and `src-tauri/tauri.conf.json`.
3. Update the changelog: the `releaseBody` in `.github/workflows/release.yml` (it feeds the GitHub release, which the in-app changelog displays). List the changes since the last release as short bullets.
4. Tag `v<version>` after the merge; the tag triggers the release workflow.
