# Development Scripts

This directory contains automation scripts for development workflows.

## copy-build-assets.mjs

Runs as part of `postbuild`. Copies the credential-store contract (`src/auth/contracts/credential-store-v3.json`) into `dist/auth/contracts/` so the built server can load it at runtime.

## inspect.mjs

Opens the MCP Inspector web UI against this checkout's **source** (run through `tsx`, no build), so it always reflects the current working tree.

### Usage

```bash
npm run inspect
SNC_TOOLSETS=table,instance npm run inspect   # override one value for this run
```

### Where the server env comes from

1. `.env` in the repo root, if present
2. otherwise the `~/.claude.json` MCP entry whose args run this repo's `src/index.ts` (the same config Claude Code uses for the dev server)

Shell variables with the same names override the file values. The env reaches the Inspector through a temp config file (mode `0600`, deleted on exit), so secrets never appear in `ps` output.
