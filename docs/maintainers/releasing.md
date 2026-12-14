# Releases

The release workflow publishes every release from the tarball that CI packed and tested.

## What the release workflow checks

Pushing a `v*` tag starts `.github/workflows/release.yml`. It publishes only when every step passes:

1. The tag is `v` followed by the `version` in `package.json`.
2. The tagged commit is on `main` (its tip or an ancestor), or is exactly the tip of the explicit `release/<version>` maintenance branch matching `package.json`. A tag on an unmerged feature branch, a different version's maintenance branch, or an obsolete maintenance candidate fails.
3. The whole CI workflow runs on the tagged commit with every lane switched on, whatever the tag changed: formatting, `pnpm check`, the built-playground check, the playground and Swift lanes, and the whole browser suite in Chromium and WebKit. The browser lane runs in Chromium and WebKit on every pull request that changes what the browser suites read. A release additionally opens the packed-consumer pages in both engines, where a pull request uses Chromium only. The [CI policy](development.md#ci-policy) lists the lanes.
4. The `native` job (`.github/workflows/native.yml`) builds the consumer from that same `package-candidate` archive and runs it in a real `WKWebView` on a GitHub-hosted macOS runner: the `core` and `host-controls` groups, `core` against the core-entry consumer, and the `native-editing` probes. The hosted runner skips `host-code-language-keyboard`, which sees no trusted Down arrow keydown there but passes on a desktop; run it locally when that menu changes. A failed scenario fails the job and blocks publishing. Its `native-evidence` artifact keeps the results for 14 days. The [native runner](../../scripts/interop/README.md) lists the groups.
5. The publish job publishes the `package-candidate` archive that the CI `check` job packed and tested, through npm trusted publishing.

To run the native job by hand, dispatch CI (`gh workflow run ci.yml --ref <branch>`), then dispatch Native with the CI run's id (`gh workflow run native.yml --ref <branch> -f run-id=<id>`).

These checks live in the tagged commit's own `release.yml`, and two settings outside the workflow add to them:

- The publish job runs in the GitHub environment `npm`, which allows deployments only from `v*` tags. Publication uses npm's OIDC trusted publishing, not a token.
- A tag ruleset lets only repository administrators create, move or delete `v*` tags.

## Publication checklist

### Focused maintenance releases

When `main` already contains features excluded from an authorized maintenance release, create `release/<version>` from the last published version. Merge only the reviewed correction, regression coverage, release metadata and required release tooling through a green pull request into that branch. The release tag must point to its exact tip. All normal CI, native verification, package-integrity and trusted-publishing gates still apply. Forward-port the correction and any release-tooling changes to `main` through a separate reviewed pull request so subsequent releases retain the fix. The tag job picks the npm dist-tag: a stable version on `main` publishes as `latest`, one from `release/<version>` as `maintenance` so it never moves `latest` back, and a prerelease as `next`.

### Every release

Implementation and publication require explicit delivery authority. A release needs no tracking issue. If a release milestone exists because the release was called, it holds scope only, and evidence does not go in it. The record of a release is its pull request, the tag, the workflow run for that tag and the GitHub Release.

Pushing a matching version tag starts npm publication. Complete the gate **before pushing the tag**, within an explicitly authorized release session.

1. Confirm that the merged issues' acceptance criteria are met and review compatibility changes. During early development, use patch increments within the current minor version. A minor or major increment requires an explicit, operator-initiated instruction naming the target version; general implementation or release approval does not authorize it. Document public API changes and migration requirements regardless of the version increment.
2. Run the checks in [development](development.md), using the bounded browser and native selection policy and the relevant changed-contract checks. Update the doc comments and the site pages to match the implemented behavior; `pnpm test:docs` checks the generated API reference.
3. Write the release notes in `docs/releases/<version>.md` and open a `chore(release): version x.y.z` pull request that changes only the notes and the `version` in `package.json`. Merge it through the usual checks. Review the packed file allowlist and confirm that the version and the tag agree.
4. Record the reviewed release commit, tested tarball SHA-256, npm integrity, decompressed tar SHA-256, offline bundle SHA-256 and verification results as release evidence in `_local/release/<version>/`, as described in [development](development.md). Retain the candidate there too.
5. Check the npm trusted-publisher configuration, then tag the merged release commit `v<version>` and push that tag. Inspect the hosted workflow's validation and publication results.
6. After the tag exists, confirm that `swift package resolve` resolves the new `v<version>` tag from a scratch package that depends on the repository.
7. Download the release workflow's `package-candidate` artifact into a separate directory, and verify publication with the command below. Then create the GitHub Release. Publish and verify each authorized release before beginning the next.

```sh
node scripts/verify-release.mjs <version> \
  _local/release/<version>/withmarfa-inkkit-<version>.tgz \
  _local/hosted-release/<version>/<version>/withmarfa-inkkit-<version>.tgz
```

Replace `<version>` with the release's version; the hosted path is the downloaded `package-candidate` artifact. The command verifies registry version and SHA-512 integrity, requires the registry's compressed archive to match the published CI archive exactly, and compares the decompressed tar byte-for-byte with the native-tested candidate. Different compression is acceptable only when decompressed tar bytes are identical; record that difference. A content mismatch blocks release completion.

The command also installs the exact registry version in a fresh consumer with an isolated npm cache, verifies declarations and CSS, builds an offline single-file bundle, and opens the main and `core` pages in Chromium and WebKit with the same runtime checks as `pnpm test:package`. It records `registry-evidence.json` and the downloaded archive in `_local/release/<version>/`. These build checks do not replace selected runtime WKWebView checks when the native boundary changes. External-app clipboard checks are exceptional and need an identified changed contract or reproduced bug, as described in [development](development.md). A source-only documentation change does not require a native run. Reuse native evidence only when the tested package inputs and relevant contract are unchanged, and record the comparison.

Do not repeat a publish after an unknown outcome without checking the registry. A published name/version cannot be replaced.

## GitHub release notes and evidence

After registry verification, create a GitHub Release for the existing tag using the approved notes in `docs/releases/<version>.md`. Use `gh release create v<version> --verify-tag --title "InkKit <version>" --notes-file docs/releases/<version>.md`, then read the release back and check its tag and notes. If it already exists, inspect it instead of creating a duplicate. Mark the newest published version as latest; historical backfills must not replace it.

`docs/releases/` holds the release-note source. The public site links to GitHub Releases, where readers see the published notes. Creating a GitHub Release does not publish or replace an npm package.

Release evidence lives in two places. The GitHub Release is the public record that the version shipped, and the workflow run for its tag holds the validation and OIDC results. The evidence behind it, meaning the tested candidate, `package-evidence.json`, `registry-evidence.json` and any native results, stays in the ignored `_local/release/<version>/` folder of the checkout that ran the release. Do not copy either into an issue or a milestone.

## Trusted publishing for later releases

In the package's npm settings, add a GitHub Actions trusted publisher with:

- Organization or user: `withmarfa`
- Repository: `inkkit`
- Workflow filename: `release.yml`
- Environment name: `npm` to accept only the publish job's environment, or blank to accept any
- Allowed actions: select `npm publish`. A configuration created after 3 September 2026 otherwise allows only `npm stage publish`, and the workflow fails.

npm attaches a trusted publisher to a package that already exists, so a new package name is published once by hand first, from a prerelease tarball such as `0.8.0-alpha.0`, and the first real version still comes from the workflow. The workflow publishes a version with a prerelease suffix under the `next` dist-tag, so when the first real version is more than two days away, release a prerelease such as `0.8.0-alpha.1` from `main` the usual way to complete the first workflow publication before the configuration expires.

The workflow uses GitHub-hosted runners, Node.js 26 and npm's OIDC authentication. npm requires version 11.5.1 or later for trusted publishing. The publish job runs in the `npm` environment with `contents: read` and `id-token: write`; no npm token is stored. Create the environment under the repository's Settings > Environments, under **Deployment branches and tags** choose **Selected branches and tags**, and add a rule of type **Tag** with the pattern `v*`. The workflow filename must match the actual file in `.github/workflows/`. Check available configuration evidence before pushing each release tag. Successful OIDC releases establish the publishing path when the workflow and package configuration are unchanged. `npm trust list @withmarfa/inkkit --json` is an optional read with npm 11.15 or later and may require account authentication; that request alone does not require local npm login. Investigate actual configuration changes or publication failures. Follow [npm's trusted-publisher documentation](https://docs.npmjs.com/trusted-publishers/).

Subsequent matching version tags validate and publish the tested tarball. OIDC publication is only proven after such a release succeeds. Do not create a new version merely to test OIDC.

A new trusted-publisher configuration must complete its first successful workflow publication within two days. Otherwise it expires; recreate it when the next actual release is ready. A prior manual publication does not establish that the OIDC workflow works. See [npm's configuration-expiry guidance](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry).

Complete the authorized release's verification and handover. App adoption and app releases remain separate delivery work.
