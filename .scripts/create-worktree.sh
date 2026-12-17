#!/bin/bash

# Snowpass - Worktree Creation Script
# This script creates a new git worktree and automatically sets it up with dependencies and configuration

set -e  # Exit on error

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check if arguments are provided
if [ $# -eq 0 ]; then
    echo "Usage: .scripts/create-worktree.sh <branch-name> <path>"
    echo "Example: .scripts/create-worktree.sh feature/new-tool ../feature-new-tool"
    echo ""
    echo "Or with -b flag to create new branch:"
    echo "Example: .scripts/create-worktree.sh -b feature/new-tool ../feature-new-tool"
    exit 1
fi

# Store the root workspace path (current directory)
ROOT_WORKSPACE_PATH=$(pwd)

# Create the worktree
echo -e "${BLUE}📁 Creating worktree...${NC}"
git worktree add "$@"

# Get the worktree path (last argument)
WORKTREE_PATH="${@: -1}"

# Make path absolute if it's relative
if [[ "$WORKTREE_PATH" != /* ]]; then
    WORKTREE_PATH="$ROOT_WORKSPACE_PATH/$WORKTREE_PATH"
fi

echo -e "${BLUE}📦 Setting up worktree at: $WORKTREE_PATH${NC}"

# Navigate to the worktree directory
cd "$WORKTREE_PATH"

# Copy .env file if it exists in the root workspace
if [ -f "$ROOT_WORKSPACE_PATH/.env" ]; then
    echo -e "${GREEN}✓ Copying .env file from root workspace${NC}"
    cp "$ROOT_WORKSPACE_PATH/.env" .env
else
    echo -e "${YELLOW}⚠ No .env file found in root workspace${NC}"
fi

# Install dependencies
echo -e "${BLUE}📦 Installing dependencies (npm install)...${NC}"
npm install

# Build the project
echo -e "${BLUE}🔨 Building project (npm run build)...${NC}"
npm run build

echo -e "${GREEN}✅ Worktree setup complete!${NC}"
echo -e "${BLUE}📂 Location: $WORKTREE_PATH${NC}"
echo ""
echo "To start working:"
echo "  cd $WORKTREE_PATH"
