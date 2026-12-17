# 🤝 Contributing to Snowpass

Thank you for your interest in contributing to our project! We welcome contributions from the community and appreciate your help in making this project better.

## 📚 Table of Contents
- [Getting Started](#getting-started)
  - [Setting up your development environment](#setting-up-your-development-environment)
- [Development Workflow](#development-workflow)
  - [Branch Structure](#branch-structure)
  - [Working with Git Worktrees (Recommended for Parallel Development)](#working-with-git-worktrees-recommended-for-parallel-development)
  - [Coordination](#coordination)
  - [Contribution Process](#contribution-process)
- [Project Structure](#project-structure)
  - [Overview](#overview)
  - [Folder Organization](#folder-organization)
- [Code Standards](#code-standards)
- [Testing](#testing)
- [Pull Request Guidelines](#pull-request-guidelines)
- [Issue Reporting](#issue-reporting)
  - [Bug Reports](#bug-reports)
  - [Feature Requests](#feature-requests)
- [Community Guidelines](#community-guidelines)

## 🚀 Getting Started

> [!NOTE]
> TLDR;
> 1. Fork the repository on GitHub
> 2. Open an issue describing your idea so it can be discussed before you build it
> 3. Clone your fork and set the upstream remote
> 4. Create your feature branch (`git checkout -b feature/amazing-feature`) OR use worktrees for parallel development (`.scripts/create-worktree.sh -b feature/amazing-feature ../worktrees/amazing-feature`)
> 5. Commit your changes (`git commit -m 'Add some amazing feature'`)
> 6. Push to your fork (`git push origin feature/amazing-feature`)
> 7. Open a Pull Request from your fork to the upstream `dev/alpha` branch

### 📋 Prerequisites
- Git installed on your local machine
- [List any specific tools, languages, or dependencies]
- MCP Inspector for testing (installation instructions below)

### 🛠️ Setting up your development environment
1. Fork the repository on GitHub, then clone your fork locally:
   ```bash
   git clone https://github.com/<your-username>/REPO-NAME.git
   cd REPO-NAME
   ```
2. Add the upstream remote so you can sync with the source repository:
   ```bash
   git remote add upstream https://github.com/ORIGINAL-OWNER/REPO-NAME.git
   git fetch upstream
   ```
3. Install dependencies:
   ```bash
   npm install
   ```

## ⚙️ Development Workflow

### 🌿 Branch Structure

Our repository follows a structured branching model:

- **`master`** - Production-ready, bug-free code that's ready for deployment [never deleted]
- **`dev/beta`** - Testing and bug fixes branch [never deleted]
- **`dev/alpha`** - Active development and new features [never deleted]
- **`feature/your-feature-title`** - Individual feature development branches
- **`defect/your-defect-title`** - Individual defect-fix branches
- **`doc/your-doc-title`** - Individual documentation update branches
- **`chore/your-chore-title`** - Individual chore branches (e.g. file cleanup, refactoring, organization, etc.)

### 🌳 Working with Git Worktrees (Recommended for Parallel Development)

Git worktrees allow you to work on multiple branches simultaneously without switching contexts. This is especially useful when developing multiple features in parallel or when you need to quickly switch between tasks.

#### 🚀 Quick Start

Create a new worktree with automatic setup:

```bash
# Create worktree from an existing branch
.scripts/create-worktree.sh feature/my-feature ../worktrees/my-feature

# Create worktree and new branch
.scripts/create-worktree.sh -b feature/new-feature ../worktrees/new-feature
```

#### ✨ What the Script Does

The `create-worktree.sh` script automatically:
- ✅ Creates a new git worktree
- ✅ Copies your `.env` file from the main workspace
- ✅ Installs npm dependencies (`npm install`)
- ✅ Builds the project (`npm run build`)

#### 📂 Recommended Directory Structure

```
snowpass-mcp/               # Main workspace (dev/alpha)
├── dev-alpha/               # Main worktree
├── worktrees/
│   ├── feature-tool-a/      # Feature A worktree
│   ├── feature-tool-b/      # Feature B worktree
│   └── bugfix-auth/         # Bugfix worktree
```

#### 💡 Usage Examples

**Scenario 1: Working on multiple features simultaneously**
```bash
# Create worktree for feature A
.scripts/create-worktree.sh -b feature/add-tool-a ../worktrees/feature-tool-a

# Create worktree for feature B
.scripts/create-worktree.sh -b feature/add-tool-b ../worktrees/feature-tool-b

# Switch between them by opening different directories
code ../worktrees/feature-tool-a
code ../worktrees/feature-tool-b
```

**Scenario 2: Quick bugfix while developing a feature**
```bash
# You're in dev-alpha working on a feature
# Urgent bug needs fixing - create a worktree from dev/beta
.scripts/create-worktree.sh -b defect/fix-urgent-bug ../worktrees/urgent-fix

# Fix the bug in the new worktree without affecting your feature work
cd ../worktrees/urgent-fix
# ... make your fixes ...
```

#### 🧹 Cleanup

When you're done with a worktree:
```bash
# Remove the worktree
git worktree remove ../worktrees/feature-name

# Or use the path directly
git worktree remove /path/to/worktree

# List all worktrees
git worktree list
```

#### ⚠️ Important Notes

- Each worktree is a separate directory but shares the same git repository history
- You can have the same branch checked out only once across all worktrees
- Changes in one worktree don't affect others until you commit and merge
- The `.env` file is copied, not linked - update it in each worktree if needed
- Dependencies are installed separately in each worktree (uses disk space but avoids conflicts)

### 👥 Coordination

Before building a contribution, open an issue describing the feature or fix so it can
be discussed and aligned with the roadmap. Post your pull request link on the issue
when it is ready for review.

### 🧭 Contribution Process

1. **Sync with upstream and create a feature branch** from the appropriate base:

   **Option A: Traditional branch workflow**
   ```bash
   # Update local dev/alpha from upstream
   git fetch upstream
   git checkout dev/alpha
   git reset --hard upstream/dev/alpha

   # For new features (branch from updated dev/alpha)
   git checkout -b feature/your-feature-title

   # For bug fixes (branch from dev/beta)
   git checkout dev/beta
   git reset --hard upstream/dev/beta
   git checkout -b feature/your-bugfix-title
   ```

   **Option B: Worktree workflow (recommended for parallel development)**
   ```bash
   # Update local dev/alpha from upstream
   git fetch upstream
   git checkout dev/alpha
   git reset --hard upstream/dev/alpha

   # Create a worktree for your feature (auto-setup included)
   .scripts/create-worktree.sh -b feature/your-feature-title ../worktrees/your-feature

   # The script will automatically copy .env, install dependencies, and build
   cd ../worktrees/your-feature
   ```

2. **Request to join the working group and align your feature**
   - Join the project Teams channel if you have not already
   - Present your idea, confirm scope, and make sure it supports the shared vision before proceeding
   - Capture action items from the discussion so they can be referenced in your pull request

3. **Develop your feature/fix**
   - Make your changes in logical, atomic commits
   - Follow our [code standards](#code-standards)
   - Organize your contributions according to [project structure](#project-structure)
   - Write clear, descriptive commit messages

4. **Test your changes** (see [Testing](#testing) section)

5. **Push your branch to your fork**:
   ```bash
   git push origin feature/your-feature-title
   ```

6. **Create a Pull Request** from your fork to the upstream repository:
   - Target `dev/alpha` for new features
   - Target `dev/beta` for bug fixes
   - Fill out the PR template completely
   - Reference any related issues

## 🏗️ Project Structure

### 🧩 Overview

Snowpass is built on the Model Context Protocol (MCP), which enables AI models to interact with ServiceNow instances. The project is organized into logical components that handle different aspects of the MCP implementation.

### 🗂️ Folder Organization

When contributing to the project, please organize your files according to the following structure:

```
project-root/
├── src/
│   ├── config/              # Configuration settings
│   │   └── index.ts
│   ├── prompts/             # Prompt templates
│   │   └── README.md
│   ├── resources/           # Resource definitions
│   │   └── README.md
│   ├── server/              # Server setup and handlers
│   │   ├── handlers.ts
│   │   └── index.ts
│   ├── services/            # Service implementations
│   │   └── servicenow.ts
│   ├── tools/               # Tool definitions and implementations
│   │   ├── table/           # Table-related tools
│   │   │   ├── getTableData.ts
│   │   │   ├── getTableFields.ts
│   │   │   └── index.ts
│   │   ├── security/        # Security-related tools
│   │   │   ├── getTableAcls.ts
│   │   │   └── index.ts
│   │   ├── utils.ts         # Tool utilities
│   │   ├── index.ts         # Main tools index
│   │   └── README.md        # Tools documentation
│   └── utils/               # General utilities
│       ├── error.ts
│       ├── logger.ts
│       └── index.ts
├── tests/                   # Test files
├── dist/                    # Compiled output
└── [other project files]
```

#### 🛠️ Tools
- **Location**: `src/tools/`
- **Purpose**: Add your custom tools in appropriate category directories
- **Organization**: 
  - Group related tools in category directories (e.g., `table/`, `security/`)
  - Each tool should be in its own file
  - Use index.ts files to re-export tools and handlers
- **Naming Convention**: 
  - Tool files: camelCase (e.g., `getTableData.ts`)
  - Tool names: snake_case (e.g., `get_table_data`)
  - Handler functions: camelCase with "handle" prefix (e.g., `handleGetTableData`)
- **Requirements**:
  - Each tool should be in its own file
  - Include proper documentation and usage examples
  - Follow the existing tool structure

#### 📚 Resources
- **Location**: `src/resources/`
- **Purpose**: Define and implement MCP resources that expose data to LLMs
- **Description**: Resources are a core primitive in the Model Context Protocol that allow servers to expose data and content that can be read by clients and used as context for LLM interactions
- **Organization**: 
  - Implement resource handlers for different data types
  - Follow the MCP resource protocol for URI formats and content types
  - Include proper documentation for each resource type

#### 💡 Prompts
- **Location**: `src/prompts/`
- **Purpose**: Store prompt templates and configurations for the MCP server
- **Format**:
  - Use markdown files for prompt templates
  - Include metadata headers when applicable
  - Organize by functionality or use case

#### ⚙️ Config
- **Location**: `src/config/`
- **Purpose**: Store configuration settings for the MCP server
- **Organization**:
  - Use clear, descriptive filenames
  - Separate configurations by environment or functionality
  - Document configuration options thoroughly

#### 🔌 Services
- **Location**: `src/services/`
- **Purpose**: Implement service integrations (e.g., ServiceNow API)
- **Organization**:
  - Create separate files for different service integrations
  - Include proper error handling and logging
  - Document service interfaces and usage


## 📐 Code Standards

### 📏 General Guidelines
- Write clean, readable, and maintainable code
- Follow the existing code style and conventions
- Include comments for complex logic
- Keep functions small and focused on a single responsibility

### 🗃️ File Organization Guidelines
- **Tools**: Each tool should be self-contained with clear dependencies
- **Resources**: Keep resources organized and documented
- **Prompts**: Use consistent formatting and include usage instructions

### 🏷️ Naming Conventions
- Use descriptive variable and function names
- Follow language-specific naming conventions
- Branch names should be descriptive: `feature/user-authentication` or `feature/fix-login-bug`
- File names should be lowercase with underscores or hyphens: `data_processor.py`, `config-manager.js`

### ✍️ Commit Messages
Follow the conventional commit format:
```
type(scope): brief description

Detailed explanation if necessary

Fixes #123
```

Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`

Example:
```
feat(tools): add data validation utility

Added comprehensive data validator tool with support for JSON, CSV, and XML formats.
Includes error reporting and data sanitization features.

Fixes #45
```

## 🧪 Testing

### ✅ Requirements
All contributions must include appropriate tests and pass existing tests.

### 🧰 Testing Framework
We use **MCP Inspector** for testing MCP tools and resources. This is the official testing tool for the Model Context Protocol.

### 🔄 Testing Process
1. Build the project first:
   ```bash
   pnpm build
   ```

2. Run the MCP Inspector to test your implementation:
   ```bash
   pnpx @modelcontextprotocol/inspector node dist/index.js
   ```

3. In the MCP Inspector interface:
   - Verify that your tools appear in the available tools list
   - Test each tool with valid and invalid inputs
   - Check that error handling works correctly
   - Verify that resources are properly exposed and accessible

4. For automated tests, add test cases to the appropriate test files in the `tests/` directory

### 📊 Test Coverage
- Aim for high test coverage on new code
- Include unit tests for individual functions
- Add integration tests for new features
- Update existing tests if you modify functionality
- Test tools, resources, and prompts for functionality and compatibility

## 📥 Pull Request Guidelines

### 📝 Before Submitting
- [ ] Code follows project standards
- [ ] Files are organized in correct folders according to the project structure
- [ ] All tests pass with MCP Inspector
- [ ] Documentation is updated if necessary
- [ ] Tool and resource implementations follow MCP protocol specifications
- [ ] Commit messages are clear and follow conventions
- [ ] Feature or fix has been aligned with the working group in the Teams channel (include link in PR description)
- [ ] PR targets the correct branch (`dev/alpha` for features, `dev/beta` for fixes, `doc/` for documentation)

### 📄 PR Template
Your pull request should include:
- **Description**: What does this PR do?
- **Type**: Feature/Bug Fix/Documentation/Tool/Resource/Config/Service/etc.
- **MCP Component**: Which MCP component does this PR affect? (Tools/Resources/Server/etc.)
- **Files Added/Modified**: List new or modified files
- **Testing**: How has this been tested with MCP Inspector?
- **Screenshots**: If applicable, include screenshots of the MCP Inspector testing
- **Related Issues**: Link to relevant issues
- **Breaking Changes**: List any breaking changes to the MCP protocol implementation

### 🔍 Review Process
1. Automated checks must pass
2. Code review by maintainers
3. Testing verification
4. File organization review
5. Approval and merge to target branch

## 🛠️ Issue Reporting

### 🐛 Bug Reports
Use the bug report template and include:
- Clear description of the issue
- Steps to reproduce
- Expected vs actual behavior
- Environment details (OS, browser, version, etc.)
- Screenshots or error messages

### ✨ Feature Requests
Use the feature request template and include:
- Clear description of the proposed feature
- Use case and benefits
- Possible implementation approach
- Examples or mockups if applicable

### 💬 Discussions
Use the Discussion tab to ask questions, share ideas, or discuss potential features or changes. Please include:
- Clear description of the topic
- Usecase and benefits
- Possible implementation approach
- Examples or mockups if applicable

## 🌟 Community Guidelines

### 🛡️ Code of Conduct
- Be respectful and inclusive
- Welcome newcomers and help them learn
- Focus on constructive feedback
- Respect different viewpoints and experiences

### 📣 Communication
- Use clear and concise language
- Be patient with questions and discussions
- Provide helpful and actionable feedback
- Tag relevant maintainers when needed

### 🆘 Getting Help
- Check existing issues and documentation first
- Use descriptive titles for new issues
- Use appropriate issue labels
- Provide sufficient context and details
- Be responsive to follow-up questions

## 🚢 Release Process

1. Features merged to `dev/alpha` branch undergo internal testing
2. Stable features move to `dev/beta` branch for broader testing
3. Thoroughly tested code is merged to `master` branch for production release

## 🏆 Recognition

Contributors will be recognized in:
- Repository contributors list
- Release notes for significant contributions
- Special recognition for major features or fixes
- Kudos on My ServiceNow site
- Major contributors will additionally receive recognition on LinkedIn

## ❓ Questions?

If you have questions about contributing, please:
- Check existing Issues and Discussions
- Create a new issue with the "question" label

Thank you for contributing to the project! We look forward to working with you 🎉

*This document is living and will be updated as the project evolves. Please check back regularly for updates.*