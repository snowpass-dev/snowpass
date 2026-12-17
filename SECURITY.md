# Security policy

servicenow-mcp is an unofficial project and is not affiliated with ServiceNow. It handles credentials for ServiceNow instances, so security reports are very welcome.

## Supported versions

Security fixes go into the latest release. Please upgrade before reporting.

| Version | Supported |
| ------- | --------- |
| 1.x     | Yes       |
| < 1.0   | No        |

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub's [private vulnerability reporting](https://github.com/yadav-prakhar/servicenow-mcp/security/advisories/new) (Security tab, "Report a vulnerability").

Include the affected component (MCP server, companion, browser extension, Docker image, plugin or bundle), the version, steps to reproduce and the impact you expect. Never include real credentials, session cookies or customer data; use a personal developer instance for reproductions.

You can expect an acknowledgement within a week. Once a fix is released, the advisory is published with credit to you unless you prefer otherwise.

Vulnerabilities in ServiceNow itself should go to ServiceNow, not to this project.

## Threat model summary

The full model, with the guardrails and the audit log, is on the [security page](https://yadav-prakhar.github.io/servicenow-mcp/security.html).

### The companion

The companion (`servicenow-mcp companion`) is a local process that stores the instance sessions captured by the MCP Connector browser extension and hands them to the MCP server. It is the only writer of the store.

- **Network exposure:** it binds to `127.0.0.1` only. Requests must carry a `Host` of `127.0.0.1:<port>` or `localhost:<port>` (plus hosts allowed with `--allow-host`), which blocks DNS rebinding. It never sends CORS headers, and rejects any `Origin` other than a `chrome-extension://` origin; for an extension's requests it must be the origin pinned at pairing. Web pages cannot call it.
- **Signed requests and proven answers:** every route except `GET /health` and pairing completion requires an `SNMCP-HMAC` authorization header: HMAC-SHA256, keyed by a key derived from the caller's secret, over the method, the request target, a timestamp, a fresh nonce and a hash of the body. Signatures older than 120 seconds and repeated nonces are refused. Every answer carries an `X-Snmcp-Proof` HMAC over the request nonce, status and body, and both clients discard answers without a valid proof. No token ever crosses the socket; session tokens and cookies travel sealed with AES-256-GCM.
- **Roles:** the extension's secret can write credentials but cannot read secrets back; the MCP secret (`mcp.token`, a `0600` file in the companion home, created once and never overwritten) can read secrets but cannot write them.
- **Pairing:** a code of 12 Crockford base32 characters (about 60 bits), valid for 5 minutes, single use, with one active code at a time. The extension proves the code without sending it. Wrong proofs never invalidate the code (pairing completion is unauthenticated, so that would let any local process lock you out); after 5 wrong proofs, further wrong ones are refused with 429 while the right one still pairs. Guessing 60 bits within 5 minutes is hopeless. The extension receives its secret sealed under a key derived from the code. The companion keeps only a key derived from that secret, inside the encrypted store, pinned to the extension's origin. At most 5 pairings are kept; a sixth replaces the one used longest ago.
- **At rest:** the whole store (instance host names and pairings included) is encrypted with AES-256-GCM, a fresh IV per write and authenticated header data. The key comes from `SNC_COMPANION_KEY`, a passphrase (`SNC_COMPANION_PASSPHRASE`, scrypt), the OS keychain (default on macOS and Windows), or a `0600` key file. Files are written atomically in a `0700` directory that must belong to you. Companion logs redact tokens, cookies and authorization headers.
- **Failure handling:** if the key the store was written with cannot be produced, the companion refuses to start and leaves the store untouched. Only a store that the right key cannot decrypt is set aside, as `store.enc.bad-<time>`, and set-aside files are never deleted. One companion runs per home (`companion.lock`).

### The MCP server

- **Configuration:** the server never reads a `.env` from its working directory, because MCP clients start it inside whatever project is open. It reads only `SNC_ENV_FILE` or the `.env` in the user config directory (`~/.config/servicenow-mcp/.env`, Windows `%APPDATA%\servicenow-mcp\.env`), applies only `SNC_*` and `LOG_LEVEL` from it, and never overrides a variable that is already set. `SNC_COMPANION_URL` must be a loopback `http` URL.
- **Guardrails:** mutating tools can be disabled entirely (`SNC_WRITE_ENABLED=false`), scripting separately (`SNC_SCRIPTING_ENABLED=false`), and record and schema writes limited by table, field and scope. The table, field and scope checks cover only the tools that write to a known table; the [security page](https://yadav-prakhar.github.io/servicenow-mcp/security.html#guardrail-reach) lists them. Password fields are always denied. Mutating calls are audited locally without field values.
- **Identity:** an AI client using these tools acts with the permissions of the ServiceNow user. Use a least-privilege account, and prefer a non-production instance.
- **HTTP transport:** it binds to loopback by default and always requires a bearer token of at least 32 characters. On loopback the token is generated once into `http.token` (`0600`) in the state directory unless `SNC_MCP_HTTP_AUTH_TOKEN` is set; any other address requires the variable. Put a TLS reverse proxy in front of it for remote use.

### What this protects against

- Other machines on the network.
- Malicious web pages, through the Host, Origin and signature checks.
- Other local OS users, or any other program, that take the companion's port first: requests carry no reusable secret, and without the key they cannot produce an answer the server or the extension accepts. The server reports that the port is held by something that is not your companion.
- Disk theft, and copies of the store in backups or sync folders, when the key is in the keychain or supplied through the environment.
- A `.env` file planted in a project you open.

### What it does not protect against

- **Malware or other code running as your OS user.** Such code can read `mcp.token` and the key file, ask the keychain for the key, or read process memory. Use OS-level protections for that.
- **The key file fallback.** When no keychain is used (the default on Linux, where the keychain is opt-in with `SNC_COMPANION_KEYCHAIN=1`) the key sits in a `0600` file in the same directory as the store, so it is not kept apart: a copy of the whole directory exposes both. On Windows, file modes are not enforced.
- **Denial of service by a program holding the port.** It can drop or delay requests, and can forward a captured request to the real companion once within its 120-second window. It cannot read sealed secrets, change a request or forge an answer, and the nonce cache refuses a second replay.
- **Session reuse by the instance owner's policies.** A captured session is as powerful as your browser session. ServiceNow may bind sessions to IP address or user agent; that is a property of the instance, not a protection this project adds.
- **Prompt injection** in data the assistant reads.

### Automatic updates

The recommended install commands, the Claude Code plugin and `companion install` (unless the package is installed globally) run `@py-element/servicenow-mcp@latest` from npm. That keeps you on the newest release with no action, at the cost of trusting every release as soon as it is published: a compromised or broken publish would reach you on the next start. If you prefer to review updates, pin a version (`@py-element/servicenow-mcp@1.0.0`) in your client config, or install globally and run `companion install` from that install.
