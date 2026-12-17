## What and why

<!-- What does this change, and what problem does it solve? Link the issue: Fixes #123 -->

## How it was tested

<!-- Commands run, instances or ServiceNow releases tried, screenshots for extension UI. -->

## Checklist

- [ ] `npm run format:check`, `npm run build` and `npm test` pass
- [ ] Extension changes: `npx vitest run --root extension` passes
- [ ] New or changed tools are documented (README / CAPABILITIES.md) and respect `SNC_WRITE_ENABLED` / `SNC_SCRIPTING_ENABLED`
- [ ] Version bumps use `node scripts/sync-version.mjs <version>`, with a CHANGELOG.md entry
- [ ] No credentials, tokens, cookies or customer instance data in code, tests or fixtures
