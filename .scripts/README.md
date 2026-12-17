# Development Scripts

This directory contains automation scripts for development workflows.

## create-worktree.sh

Automates git worktree creation with automatic setup.

### Usage

```bash
.scripts/create-worktree.sh -b <branch-name> <path>
```

### Example

```bash
# Create a new worktree for a feature branch
.scripts/create-worktree.sh -b feature/new-tool ../feature-new-tool

# Create a worktree from existing branch
.scripts/create-worktree.sh dev/beta ../beta-worktree
```

### What it does

1. Creates a git worktree at the specified path
2. Copies `.env` file from the root workspace
3. Runs `npm install` to install dependencies
4. Runs `npm run build` to build the project

This ensures each worktree is fully functional and ready for development immediately after creation.

## inspect.mjs

Opens the MCP Inspector web UI against this checkout's **source** (run through `tsx`, no build), so it always reflects the current working tree.

### Usage

```bash
npm run inspect
SNOWPASS_TOOLSETS=table,instance npm run inspect        # override one value for this run
```

### Where the server env comes from

1. `.env` in the repo root, if present
2. otherwise the `~/.claude.json` MCP entry whose args run this repo's `src/index.ts` (the same config Claude Code uses for the dev server)

Shell variables with the same names override the file values. The env reaches the Inspector through a temp config file (mode `0600`, deleted on exit), so secrets never appear in `ps` output.

