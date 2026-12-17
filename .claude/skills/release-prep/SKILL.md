---
name: release-prep
description: >-
  This skill should be used when the user asks to "prepare a release",
  "cut a new version", "bump the version", "create a release",
  "release prep", "do a release", or mentions releasing, versioning,
  or changelog updates for Snowpass.
---

# Release Preparation Skill

Lean release flow for this repository: analyze changes, bump the version, update the
changelog, then tag — with user confirmation before every shared-state git operation.

---

## Phase 0: Pre-flight + Analysis

### Pre-flight

1. `git rev-parse --abbrev-ref HEAD` must be the release branch (ask the user which branch
   releases are cut from if unclear), and `git status --short` must be clean. If not, warn
   the user and stop.
2. `git fetch origin --tags --prune` and fast-forward pull the release branch.
3. Run `npm test` and `npm run build`. A failure is a blocker. Report it and stop.

### Analyze the release

Use an Agent (general-purpose, description `"analyze release changes"`):

```
You are a release analyzer for Snowpass. Do NOT make any file edits. Research only.

1. Get the previous tag:
   git describe --tags --abbrev=0

2. Get all commits since that tag:
   git log {prev_tag}..HEAD --oneline --no-decorate

3. Read the "## [Unreleased]" section of CHANGELOG.md (when present). It is curated during
   development and is the PRIMARY source for the changelog body. Use the commit list only to
   find changes the Unreleased section is missing. Do not duplicate entries.
   Commit prefix → section for any gap-fill: feat: → Added, fix: → Fixed,
   security fixes → Security, removals → Removed,
   chore:/docs:/refactor:/ci:/build:/style:/perf:/test: → Changed.

4. Extract PR numbers from (#NNN) patterns in commit messages.

5. Count tools and toolsets from the BUILT REGISTRY, never from source greps:
     npm run build
     node --input-type=module -e "import { TOOLSETS } from './dist/toolsets/index.js'; console.log('toolsets', TOOLSETS.length, 'tools', TOOLSETS.reduce((a,t)=>a+t.tools.length,0)); for (const t of TOOLSETS) console.log(t.id, t.tools.length)"
   Compare the totals against any counts claimed in README.md and report mismatches.

6. Suggest version bump type:
   - Any BREAKING CHANGE or !: → major
   - Any feat: → minor
   - Only fix/chore/docs → patch

7. Output these structured sections clearly labeled:

RELEASE_SUMMARY:
- prev_version: {tag}
- suggested_bump: major|minor|patch
- suggested_version: {X.Y.Z}
- tool_count: {N}
- toolset_count: {N}
- readme_mismatches: (list, if any)

CHANGELOG_BODY:
(Keep a Changelog format using the section headings already used in [Unreleased]
(### Security, ### Added, ### Changed, ### Removed, ### Fixed, ...). Include only
sections with entries. Include PR links as (#NNN).)

TAG_SUMMARY:
(Single-line description for the git tag message, summarizing the release)
```

---

## Phase 1: User Confirmation + Version Bump

Present the analyzer output (previous/suggested version, categorized changes, counts and
any README mismatches, suggested tag summary). Ask the user to **confirm or override** the
version. Store it as `NEW_VERSION`, the previous tag as `PREV_VERSION`.

Then bump:

1. `package.json` `"version": "{NEW_VERSION}"` — the single source of truth;
   `src/version.ts` reads it at runtime, so do not edit `src/`.
2. Fix any README.md tool/toolset count mismatches the analyzer reported.
3. Run `npm install` and verify `package-lock.json` picked up the version
   (`git diff --stat`).

---

## Phase 2: Changelog

### CHANGELOG.md

1. Replace the `## [Unreleased]` content with `CHANGELOG_BODY` under a new heading
   `## [{NEW_VERSION}] - {YYYY-MM-DD}` (today's date).
2. Leave an empty `## [Unreleased]` heading directly above it.
3. Update the compare links at the bottom (point `[Unreleased]` at
   `{NEW_VERSION}...HEAD`, add a `[{NEW_VERSION}]` link) once the repository has a
   public home; until then keep the existing link style.

### README.md

Check whether any feature descriptions need updating based on the changes. Edit only if
there are real feature changes to document.

---

## Phase 3: CLAUDE.md Audit

Review CLAUDE.md against the release: toolset list, counts, and any changed patterns.
CLAUDE.md edits may require explicit user approval.

---

## Phase 4: Git Operations (Sequential, User Confirmations)

**Confirm each step with the user before proceeding.**

### 1. Stage + Commit

Show the user `git status` first, then:

```bash
git add -A && git commit --no-gpg-sign -m "chore: prepare release v{NEW_VERSION}"
```

### 2. Push

```bash
git push origin {RELEASE_BRANCH}
```

### 3. Create Tag (UNSIGNED, annotated)

Prefix by bump type: major → `Milestone:`, minor → `Minor:`, patch → `Patch:`.

```bash
git -c tag.gpgSign=false tag -a {NEW_VERSION} -m "{Prefix} {TAG_SUMMARY}"
```

(`git tag --no-gpg-sign` is not a valid flag, so use `-c tag.gpgSign=false`.)

### 4. Push Tag

```bash
git push origin {NEW_VERSION}
```

### 5. GitHub Release (once the repo has a public remote)

```bash
npm pack   # runs prepack (npm run build); produces snowpass-mcp-{NEW_VERSION}.tgz (gitignored)
gh release create {NEW_VERSION} snowpass-mcp-{NEW_VERSION}.tgz \
  --title "{NEW_VERSION}" --notes-file /tmp/release-notes-{NEW_VERSION}.md
```

Pass the notes with `--notes-file` if they contain quotes or backticks. Verify the uploaded
asset's digest matches `shasum -a 256 snowpass-mcp-{NEW_VERSION}.tgz`.

### 6. Final Checklist

- [ ] Pre-flight: tests, build
- [ ] Version bumped in package.json; package-lock.json synced
- [ ] README counts verified against the built registry
- [ ] CHANGELOG.md: Unreleased → [{NEW_VERSION}]
- [ ] CLAUDE.md audited
- [ ] Release commit created and pushed
- [ ] Unsigned annotated tag {NEW_VERSION} created and pushed
- [ ] GitHub release created with .tgz asset (if applicable)

---

## Workflow Rules

1. **Always confirm** before: committing, pushing, creating tags, creating releases
2. **Run `npm install`** after version bumps to keep the lockfile in sync
3. **Use today's date** for changelog entries and release timestamps
4. If a phase has nothing to do, handle it gracefully and say so
5. Present the **summary checklist** at the end

---

## Known Pitfalls (learned in the field)

1. **`NODE_ENV=production` in the shell silently breaks `npm ci`/`npm install`.** npm treats
   it as `omit=dev` and skips devDependencies (typescript, vitest, tsc-alias, @types/*), so
   the build fails at `tsc`/`postbuild` even though the working tree is clean. The repo's
   `.npmrc` sets `include=dev` to override this. Verify with `npm config get include`
   (should print `dev`), or run `unset NODE_ENV && npm ci`.
2. **CLAUDE.md is a protected file for agent writes.** The edit is blocked until the user
   approves it explicitly.
3. **Counting is registry-only.** Dispatch lives in the toolset registry, so source greps of
   `toolHandler.ts` return nothing. Count from `dist/toolsets/index.js` (Phase 0 step 5), or
   `grep -r "= defineTool(" src/tools --include="*.ts" --exclude="*.test.ts" | wc -l`.
4. **Tags and commits are not signed** — local git config may enable signing by default, so
   always pass `--no-gpg-sign` for commits and `-c tag.gpgSign=false` for tags.
