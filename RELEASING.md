# Releasing

Releases are cut by [release-please](https://github.com/googleapis/release-please): conventional commits on `main` keep a release PR open; merging it tags `vX.Y.Z`, writes the CHANGELOG and creates the GitHub release. The `publish` job in `.github/workflows/release-please.yml` then **stages** that version on npm with trusted publishing (no token, with provenance). It goes live only when a maintainer approves it with 2FA, so a compromised CI run can't ship on its own.

## One-time setup (maintainer)

1. **npm account** with 2FA on: `npm login`.
2. **First publish by hand** (npm can only link a trusted publisher to a package that exists):
   ```sh
   git switch main && git pull
   bun install --frozen-lockfile
   cd packages/kostprobe
   npm publish --dry-run          # check the file list: dist/, schemas/, README, package.json
   npm publish --access public    # prepublishOnly builds UI + CLI and runs publint first
   ```
3. **Trusted publisher:** npmjs.com → package `kostprobe` → Settings → Trusted publishing → GitHub Actions:
   owner `saurluca`, repository `kostprobe`, workflow `release-please.yml`, environment `npm`.
   Leave "Allow npm publish" and "Allow npm dist-tag" **unchecked** (staged publishing only).
   Then set "Publishing access" to *require 2FA and disallow tokens*.
4. **GitHub:** repo Settings → Environments → create `npm` (optionally limit it to `main`).
   Settings → Secrets and variables → Actions → Variables → add `NPM_PUBLISH` = `true`.

From then on, merging a release PR stages it. Approve it (npm ≥ 12):

```sh
npm stage list kostprobe       # shows the staged version and its id
npm stage approve <id>         # asks for 2FA; then it's live
```

Or approve it on npmjs.com. `npm stage reject <id>` drops a bad one. To publish the current version by hand (for example after a failed run), run the workflow from the Actions tab ("Run workflow"); it skips versions already on npm.

## Check a release

```sh
npm view kostprobe version
cd "$(mktemp -d)" && npx -y kostprobe@latest --version
```

Versions can't be reused, and unpublishing only works within 72 hours. Prefer a new patch release over unpublishing.
