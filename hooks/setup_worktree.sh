#!/bin/bash

echo "Setting up worktree..."

# Copy environment files from the original workspace
if [ -f "$ROOT_WORKSPACE_PATH/.env" ]; then
    echo "Copying .env file..."
    cp "$ROOT_WORKSPACE_PATH/.env" .env
fi

if [ -f "$ROOT_WORKSPACE_PATH/.env.local" ]; then
    echo "Copying .env.local file..."
    cp "$ROOT_WORKSPACE_PATH/.env.local" .env.local
fi

# Install dependencies
if [ -f "package.json" ]; then
    echo "Installing npm dependencies..."
    npm install
fi

echo "Worktree setup complete!"
exit 0
