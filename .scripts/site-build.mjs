/**
 * Docs-site generator: reads the built tool registry and the guide resources
 * from dist/ and writes a static site into docs/ (served by GitHub Pages).
 *
 * Run `npm run build` first, then `node .scripts/site-build.mjs`.
 */
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs");
const SITE = "https://snowpass-dev.github.io/snowpass";
const REPO = "https://github.com/snowpass-dev/snowpass";

const { TOOLSETS } = await import(join(ROOT, "dist/toolsets/index.js"));
const { guideResources } = await import(join(ROOT, "dist/resources/guides/index.js"));

const esc = (s) =>
	String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Inline markdown: code, bold, links. Escapes first. */
function inline(md) {
	return esc(md)
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
}

/** Just enough markdown for the guides: headings, lists, fenced code, paragraphs. */
function mdToHtml(md) {
	const out = [];
	const lines = md.split("\n");
	let list = false;
	let code = false;
	let codeLines = [];
	const closeList = () => {
		if (list) out.push("</ul>");
		list = false;
	};
	for (const line of lines) {
		if (line.startsWith("```")) {
			if (code) {
				out.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
				codeLines = [];
			} else {
				closeList();
			}
			code = !code;
			continue;
		}
		if (code) {
			codeLines.push(line);
			continue;
		}
		const h = /^(#{1,4})\s+(.*)$/.exec(line);
		if (h) {
			closeList();
			const level = Math.min(h[1].length + 1, 4);
			out.push(`<h${level}>${inline(h[2])}</h${level}>`);
			continue;
		}
		if (/^\s*-\s+/.test(line)) {
			if (!list) out.push("<ul>");
			list = true;
			out.push(`<li>${inline(line.replace(/^\s*-\s+/, ""))}</li>`);
			continue;
		}
		if (line.trim() === "") {
			closeList();
			continue;
		}
		closeList();
		out.push(`<p>${inline(line)}</p>`);
	}
	closeList();
	if (code && codeLines.length) out.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
	return out.join("\n");
}

const STYLE = `
:root { --ink:#1c2430; --muted:#5b6878; --accent:#1d4e89; --ice:#7ce0f9; --bg:#fbfcfe; --card:#f1f5fa; --border:#dde5ee; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16.5px/1.65 -apple-system,"SF Pro Text","Segoe UI",system-ui,sans-serif; }
.page { max-width:860px; margin:0 auto; padding:34px 26px 110px; }
nav { display:flex; align-items:center; gap:18px; margin-bottom:38px; flex-wrap:wrap; }
nav img { width:40px; }
nav .name { font-weight:700; font-size:19px; margin-right:auto; }
nav a { color:var(--accent); text-decoration:none; font-size:15px; }
nav a.current { font-weight:700; }
h1 { font-size:34px; letter-spacing:-.02em; margin:0 0 6px; }
h2 { font-size:24px; margin:44px 0 10px; letter-spacing:-.01em; }
h3 { font-size:18px; margin:26px 0 8px; }
p,li { color:#2a3443; }
.lead { font-size:19px; color:var(--muted); margin-top:0; }
code { font:14px/1.5 ui-monospace,"SF Mono",Menlo,monospace; background:var(--card); border:1px solid var(--border); border-radius:5px; padding:1px 6px; }
pre { background:#0b2545; color:#dceafc; border-radius:10px; padding:16px 18px; overflow-x:auto; font:13.5px/1.6 ui-monospace,"SF Mono",Menlo,monospace; }
pre code { background:none; border:none; color:inherit; padding:0; }
table { border-collapse:collapse; width:100%; margin:14px 0; font-size:15px; }
th,td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--border); vertical-align:top; }
th { color:var(--muted); font-weight:600; font-size:13px; text-transform:uppercase; letter-spacing:.05em; }
.card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px 20px; margin:14px 0; }
.pill { display:inline-block; background:var(--card); border:1px solid var(--border); border-radius:999px; padding:3px 12px; font-size:13.5px; color:var(--muted); margin:2px 6px 2px 0; }
.muted { color:var(--muted); }
footer { margin-top:70px; padding-top:18px; border-top:1px solid var(--border); font-size:13.5px; color:var(--muted); }
a { color:var(--accent); }
.toolset h3 { margin-bottom:4px; }
.tool { margin:10px 0 14px; }
.tool code { font-weight:600; }
.tool p { margin:4px 0 0; font-size:14.5px; color:var(--muted); }
`;

function layout({ title, description, body, root = ".", current = "" }) {
	const nav = [
		["index.html", "Install", "install"],
		["tools.html", "Tools", "tools"],
		["index.html#guides", "Guides", "guides"],
		[REPO, "GitHub", ""],
		["https://www.npmjs.com/package/snowpass-mcp", "npm", ""]
	]
		.map(
			([href, label, id]) =>
				`<a href="${href.startsWith("http") ? href : `${root}/${href}`}"${id && id === current ? ' class="current"' : ""}>${label}</a>`
		)
		.join("\n\t\t");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:image" content="${SITE}/assets/social-cover.png" />
<link rel="icon" href="${root}/assets/logo.svg" />
<style>${STYLE}</style>
</head>
<body>
<div class="page">
	<nav>
		<img src="${root}/assets/logo.svg" alt="" />
		<span class="name">Snowpass</span>
		${nav}
	</nav>
${body}
	<footer>
		Apache-2.0. Snowpass is a fork of <a href="https://github.com/yadav-prakhar/servicenow-mcp">servicenow-mcp</a>
		by Prakhar Yadav, maintained by <a href="https://github.com/bry1026">Bryan Marin</a>.
		It is an independent project, not affiliated with or endorsed by ServiceNow, Inc.
		"ServiceNow" is a trademark of ServiceNow, Inc., used here only to describe what the
		server connects to.
	</footer>
</div>
</body>
</html>
`;
}

const toolCount = TOOLSETS.reduce((a, t) => a + t.tools.length, 0);

// ---------- index ----------
const guideCards = guideResources
	.map((g) => {
		const slug = g.uri.split("/").pop();
		return `<p><a href="guides/${slug}.html"><strong>${esc(g.name)}</strong></a><br /><span class="muted">${esc(g.description)}</span></p>`;
	})
	.join("\n");

const index = layout({
	title: "Snowpass — zero-setup MCP server for ServiceNow",
	description:
		"Browser-SSO auth by default: no service account, no OAuth app, no token. 59 tools for records, schema, ACLs, Service Portal, update sets, scripts and logs.",
	current: "install",
	body: `
	<h1>Zero-setup MCP server for ServiceNow</h1>
	<p class="lead">No service account, no OAuth app, no token. The first tool call opens a real
	browser login; you sign in the way you always do (SSO and MFA included) and Snowpass reuses
	that session. Your own roles and ACLs apply unchanged.</p>
	<p>
		<span class="pill">${toolCount} tools</span>
		<span class="pill">${TOOLSETS.length} toolsets</span>
		<span class="pill">any instance</span>
		<span class="pill">zero required configuration</span>
	</p>

	<h2 id="install">Install</h2>
	<pre><code># Claude Code
claude mcp add snowpass -- npx -y snowpass-mcp</code></pre>
	<pre><code>// Claude Desktop / Cursor / Windsurf / VS Code (mcpServers block)
{
  "mcpServers": {
    "snowpass": { "command": "npx", "args": ["-y", "snowpass-mcp"] }
  }
}</code></pre>
	<p>Requirements: Node 20+ (24+ recommended) and a desktop browser. Basic auth, token and
	OAuth remain available for CI boxes and integration accounts; see the
	<a href="${REPO}#credentialed-auth-opt-in">README</a>.</p>

	<h2>Why agents need more than a raw API</h2>
	<p>ServiceNow answers many mistakes with success. Measured on a live instance: a misspelled
	field in a query makes the platform drop that condition and return every row in the table;
	a write to an unknown or read-only field returns HTTP&nbsp;200 with the field ignored; offset
	pagination without a unique sort returned 431 duplicate rows out of 2,000. A person notices
	something is off. An agent takes the response literally.</p>
	<p>Snowpass checks queries against the live schema before sending them, verifies after every
	write that what was stored matches what was sent (including journal fields, which never echo
	back), keeps paging deterministic, and returns <code>warnings</code> and
	<code>verified: false</code> when ServiceNow's "success" should not be trusted.</p>

	<h2>Write safety</h2>
	<p>Writes are on by default and guarded: a master switch (<code>SNOWPASS_WRITE_ENABLED</code>),
	a scripting switch, table and field denylists, scope prefixes, and a local JSONL audit trail
	(names and hashes, never values). Set one variable and the server runs fully read-only.</p>

	<h2 id="guides">Guides</h2>
	<p>Snowpass serves these as MCP resources (<code>guide://snowpass/…</code>), so agents can read
	them mid-task. They are also readable here:</p>
${guideCards}

	<h2>Configuration</h2>
	<p>Everything is optional. The most useful variables:</p>
	<table>
		<tr><th>Variable</th><th>Default</th><th>Meaning</th></tr>
		<tr><td><code>SNOWPASS_AUTH_TYPE</code></td><td><code>browser</code></td><td><code>browser</code>, <code>basic</code>, <code>token</code>, <code>oauth</code></td></tr>
		<tr><td><code>SNOWPASS_BASE_URL</code></td><td>—</td><td>Default instance for calls without <code>instanceUrl</code></td></tr>
		<tr><td><code>SNOWPASS_WRITE_ENABLED</code></td><td><code>true</code></td><td>Write guard master switch (<code>false</code> = read-only)</td></tr>
		<tr><td><code>SNOWPASS_TOOLSETS</code></td><td><code>all</code></td><td>Comma-separated toolset ids</td></tr>
		<tr><td><code>SNOWPASS_STATE_DIR</code></td><td><code>~/.snowpass</code></td><td>Browser profile + metadata location (never secrets)</td></tr>
		<tr><td><code>SNOWPASS_BROWSER_PATH</code></td><td>auto</td><td>Which browser opens the login window</td></tr>
		<tr><td><code>SNOWPASS_TELEMETRY_ENABLED</code></td><td><code>false</code></td><td>Off unless you point it at your own endpoint</td></tr>
	</table>
	<p>The full reference, including OAuth and HTTP-transport settings, is in the
	<a href="${REPO}#configuration-reference">README</a>.</p>
`
});

// ---------- tools ----------
const toolsBody = TOOLSETS.map((ts) => {
	const tools = ts.tools
		.map((t) => {
			const d = t.definition.description ?? "";
			const first = d.split(/(?<=\.)\s+/)[0] ?? "";
			return `<div class="tool"><code>${esc(t.definition.name)}</code><p>${esc(first)}</p></div>`;
		})
		.join("\n");
	return `<section class="toolset"><h3><code>${esc(ts.id)}</code> <span class="muted">(${ts.tools.length})</span></h3>\n${tools}</section>`;
}).join("\n");

const tools = layout({
	title: `Snowpass tools — ${toolCount} tools in ${TOOLSETS.length} toolsets`,
	description: "Every Snowpass tool, grouped by toolset, with what it does.",
	current: "tools",
	body: `
	<h1>Tools</h1>
	<p class="lead">${toolCount} tools in ${TOOLSETS.length} toolsets. All are enabled by default;
	filter with <code>SNOWPASS_TOOLSETS</code>. Each description below is the first sentence the
	agent sees.</p>
${toolsBody}
`
});

// ---------- guides ----------
mkdirSync(join(OUT, "guides"), { recursive: true });
mkdirSync(join(OUT, "assets"), { recursive: true });
for (const g of guideResources) {
	const slug = g.uri.split("/").pop();
	const text = await g.getContent();
	const page = layout({
		title: `${g.name} — Snowpass guides`,
		description: g.description,
		root: "..",
		current: "guides",
		body: `\n<p class="muted">Served to agents as the MCP resource <code>${esc(g.uri)}</code>.</p>\n${mdToHtml(text)}\n`
	});
	writeFileSync(join(OUT, "guides", `${slug}.html`), page);
}

writeFileSync(join(OUT, "index.html"), index);
writeFileSync(join(OUT, "tools.html"), tools);
writeFileSync(join(OUT, ".nojekyll"), "");
copyFileSync(join(ROOT, "asset/logo.svg"), join(OUT, "assets/logo.svg"));
copyFileSync(join(ROOT, "asset/social-cover.png"), join(OUT, "assets/social-cover.png"));
console.log(`docs/ written: index, tools, ${guideResources.length} guides`);
