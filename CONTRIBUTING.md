# Contributing to ServiceNow MCP

Thanks for helping. Issues, pull requests and ideas are all welcome. ServiceNow MCP is an unofficial project and is not affiliated with ServiceNow, Inc.

For larger changes (a new toolset, a change to the companion protocol, a new dependency), open an issue or a [discussion](https://github.com/yadav-prakhar/servicenow-mcp/discussions) first, so we can agree on the approach before you build it. Security problems go through [private vulnerability reporting](https://github.com/yadav-prakhar/servicenow-mcp/security/advisories/new), never a public issue (see [SECURITY.md](SECURITY.md)).

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Set up

You need Node.js 24.2 or newer (`.nvmrc` names 24.2.0), npm, and git. Python 3 is only needed to rebuild the website.

```sh
git clone https://github.com/<you>/servicenow-mcp.git
cd servicenow-mcp
npm install --include=dev   # --include=dev matters if your shell exports NODE_ENV=production
npm run build
npm test
```

The repository uses npm and commits `package-lock.json`; please do not add a pnpm or yarn lockfile.

To try your changes in a real client, run the server from source with `npm run dev` (stdio), point a client at `node /path/to/servicenow-mcp/dist/index.js` after `npm run build`, or open the MCP Inspector with `npm run inspect`. A free [personal developer instance](https://developer.servicenow.com/) is the right place to test; never test against an instance whose data you are not allowed to touch.

## Everyday commands

| Command | What it does |
| --- | --- |
| `npm run build` | Type-check and compile `src/` to `dist/` (`tsc`, then path aliases and the contract JSON are copied). |
| `npm test` | All tests: the server suite (`vitest run`) and the extension suite (`vitest run --root extension`). |
| `npm run test:extension` | The extension tests only. |
| `npm run test:watch` | Vitest in watch mode. |
| `npm run test:coverage` | Server tests with coverage. |
| `npm run format` / `npm run format:check` | Prettier (tabs, see `.prettierrc`). CI runs the check. |
| `npm run dev` | Run the server from source with `tsx`. |
| `npm run inspect` | Open the MCP Inspector against the source tree. |
| `npm run site:build` | Regenerate the website in `docs/` (see below). |
| `npm run validate:manifests` | Offline checks of the plugin, marketplace, `server.json`, `.mcpb` and extension manifests. |
| `npm run version:check` | Fail if any manifest's version differs from `package.json`. |
| `npm run pack:extension` | Zip the extension into `dist-artifacts/`. |
| `npm run build:mcpb` | Build the Claude Desktop bundle into `dist-artifacts/`. |

## Project layout

```text
src/
  index.ts              entry point (the servicenow-mcp bin)
  cli/                  argument parsing, help, `companion` and `doctor` commands
  server/               MCP server wiring: tool, prompt and resource handlers; http/ is Streamable HTTP
  config/               environment and .env loading, write policy
  toolsets/             toolset registry (SNC_TOOLSETS), shared tool types, defineTool
  tools/<toolset>/      one file per tool, plus index.ts listing the toolset's tools
  services/             ServiceNow REST calls used by the tools
  auth/                 basic, token and OAuth providers; companion client; contracts/credential-store-v3.json
  companion/            the local companion: HTTP server, signed protocol, encrypted store, keys, service install
  prompts/, resources/  MCP prompts and the resources that mirror them
  utils/                guardrails, audit log, logging, pagination and other helpers
tests/helpers/          shared test setup and fakes (companion harness, mock auth, fixtures)
extension/              MCP Connector for ServiceNow (Manifest V3, plain JavaScript, no build step)
  lib/, popup/, test/   extension modules, popup UI, its vitest suite
plugin/                 Claude Code plugin: .mcp.json, skills/, .claude-plugin/plugin.json
.claude-plugin/         Claude Code marketplace manifest
mcpb/                   Claude Desktop bundle manifest
server.json             MCP Registry entry
scripts/                release helpers (version sync, manifest checks, packing) and site/ (website generator)
docs/                   the generated website, served by GitHub Pages
```

Tests sit next to the code they test, as `*.test.ts` (server) or under `extension/test/` (extension). Module READMEs such as [src/auth/README.md](src/auth/README.md) explain the wiring of their area, and [CODING_STANDARDS.md](CODING_STANDARDS.md) collects rules learned from past mistakes. Read both before changing auth, credentials or HTTP handling.

## Adding or changing a tool

1. Create `src/tools/<toolset>/<toolName>.ts`. Export the MCP tool definition and an entry built with `defineTool({ definition, handle, ... })` from `src/toolsets/types.ts`. Set `mutates: true` for anything that changes data (it is then hidden by `SNC_WRITE_ENABLED=false` and audited), `requiresScripting: true` for anything that runs or creates code, and `writeGuard` / `writeTable` when the table, field and scope checks should treat it differently (see `src/utils/guardrails.ts`).
2. Add the entry to the `tools` array in `src/tools/<toolset>/index.ts`. A new toolset also goes into `TOOLSETS` in `src/toolsets/index.ts`.
3. Tools that talk to an instance accept the shared `instanceUrl` property (`src/tools/instanceUrlSchema.ts`) and go through the instance-aware services, so they work with browser-captured sessions.
4. Write tests next to the tool. Build fixtures from a real instance response, not from the code under test.
5. The registry snapshot in `src/toolsets/__snapshots__/` records every tool's name and schema. Review the diff and update it with `npx vitest run -u src/toolsets` when the change is intended.
6. Document it: the toolset table and tool count in README.md, CAPABILITIES.md, and a one-line summary in `scripts/site/summaries.py` (the site build fails without one). Then run `npm run site:build`.

## Companion protocol and extension

The companion, the MCP server and the extension share a contract: `src/auth/contracts/credential-store-v3.json` describes every route, header and field, and `src/companion/__fixtures__/protocol-vectors.json` holds test vectors that both the Node implementation and the extension's WebCrypto implementation must reproduce. A protocol change updates the contract, regenerates the vectors with `node src/companion/__fixtures__/generate-protocol-vectors.mjs`, and keeps both test suites green. Constants shared with the extension (`src/companion/constants.ts` and `extension/lib/constants.js`) are compared by a test.

The extension has no build step. Load `extension/` unpacked in `chrome://extensions` (Developer mode), click the reload icon after each edit, and run `npm run test:extension`. Keep `extension/README.md` and `extension/PRIVACY.md` in step with what the code does.

## Website

`docs/` is generated; do not edit its HTML by hand. The pages come from `scripts/site/fragments/*.html`, the tool list from the live registry (`scripts/site/dump-tools.mts` writes `scripts/site/tools.json`), and the tool summaries from `scripts/site/summaries.py`. Edit those, run `npm run site:build`, and commit the regenerated `docs/` with your change. CSS, JavaScript and images live in `docs/assets/` and are edited directly. README.md is written by hand.

## Pull requests

- Branch from `main`, keep each pull request to one change, and fill in the [pull request template](.github/pull_request_template.md).
- Before pushing: `npm run format:check`, `npm run build` and `npm test`. For manifest or plugin changes also `npm run validate:manifests` and, if you have the Claude Code CLI, `claude plugin validate .` and `claude plugin validate ./plugin`.
- CI runs the same checks on Ubuntu, macOS and Windows. Keep tests platform-neutral: build POSIX paths with `path.posix`, guard file-mode assertions on Windows, and do not rely on POSIX signals there.
- Never commit credentials, session cookies, tokens or data from a real customer instance, in code, tests or fixtures. Use names such as `dev12345` and `acme`.
- Commit messages: a short imperative summary line (`Add get_email_log`, `Fix pagination for get_sp_pages`), with details in the body when they help.

## Releasing

Releases are cut by the maintainer from `main` by pushing a tag; `.github/workflows/release.yml` does the rest.

1. Pick the version and run `node scripts/sync-version.mjs X.Y.Z`. It updates `package.json`, `package-lock.json`, `server.json`, the plugin manifest, the `.mcpb` manifest and the extension manifest (the extension gets `X.Y.Z` without any pre-release suffix, because Chrome only accepts numbers).
2. Add a `## [X.Y.Z] - YYYY-MM-DD` section to CHANGELOG.md (the release notes are taken from it) and update the compare links at the bottom.
3. Run `npm run site:build` so the website footer shows the new version, then the usual checks.
4. Merge to `main`, then tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`. The tag must equal `v` plus the `package.json` version. A version with a pre-release suffix (`1.2.0-beta.1`) is published to npm under the `next` tag, gets no `latest` or major Docker tags, skips the MCP Registry, and is marked as a pre-release on GitHub.

The workflow verifies and builds everything, publishes to npm, then creates the GitHub Release (extension zip, `.mcpb`, checksums), pushes the multi-arch image to GHCR and publishes `server.json` to the MCP Registry. Every step skips work that is already done, so a failed run can be re-run.

Pre-release versions share their numeric part with the final release in the extension manifest. Do not upload a pre-release extension build to the Chrome Web Store, or the final release will need a higher number.

### One-time setup before the first release

- Make the repository public. GitHub Pages on the free plan, npm provenance and anonymous GHCR pulls all need it.
- **Pages:** in Settings, Pages, set the source to GitHub Actions, then run the Pages workflow once by hand (Actions, Pages, Run workflow). It otherwise only redeploys when `docs/` changes.
- **npm:** trusted publishing can only be configured for a package that already exists, so the first publish uses a token. Create a granular npm access token that can publish `@py-element/servicenow-mcp` and store it as the `NPM_TOKEN` repository secret. A token publish carries no provenance.
- **After the first release:** in the package settings on npmjs.com, add a trusted publisher (GitHub Actions, repository `yadav-prakhar/servicenow-mcp`, workflow `release.yml`, no environment), shortly before the next tag. Then delete the `NPM_TOKEN` secret and revoke the token. From then on npm publishes over OIDC and adds provenance automatically.
- **GHCR:** the first image push creates a private package. Open it under the repository's Packages, Package settings, and change its visibility to public. This cannot be undone.
