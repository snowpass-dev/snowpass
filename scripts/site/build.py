#!/usr/bin/env python3
"""Builds docs/*.html for the ServiceNow MCP site from fragments + tools.json."""
import html
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
OUT = REPO / "docs"
SITE = "https://yadav-prakhar.github.io/servicenow-mcp/"
GH = "https://github.com/yadav-prakhar/servicenow-mcp"
NPM = "https://www.npmjs.com/package/@py-element/servicenow-mcp"
# The footer version follows package.json, so a release only needs scripts/sync-version.mjs.
VERSION = json.loads((REPO / "package.json").read_text())["version"]

sys.path.insert(0, str(HERE))
from summaries import SUMMARY, TOOLSET_INFO  # noqa: E402

TOOLSETS = json.loads((HERE / "tools.json").read_text())
TOOL_COUNT = sum(len(ts["tools"]) for ts in TOOLSETS)
TOOLSET_COUNT = len(TOOLSETS)

missing = [t["name"] for ts in TOOLSETS for t in ts["tools"] if t["name"] not in SUMMARY]
if missing:
    sys.exit(f"missing summaries: {missing}")
for ts in TOOLSETS:
    if ts["id"] not in TOOLSET_INFO:
        sys.exit(f"missing toolset info: {ts['id']}")

PAGES = [
    ("install", "install.html", "Install"),
    ("configuration", "configuration.html", "Configure"),
    ("tools", "tools.html", "Tools"),
    ("extension", "extension.html", "Extension"),
    ("security", "security.html", "Security"),
    ("troubleshooting", "troubleshooting.html", "Troubleshooting"),
]
DOC_TITLES = {
    "install": "Installation",
    "configuration": "Configuration",
    "tools": "Tools reference",
    "extension": "Companion and extension",
    "security": "Security",
    "troubleshooting": "Troubleshooting",
}

ICON_SUN = '<svg class="i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/></svg>'
ICON_MOON = '<svg class="i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/></svg>'
ICON_GH = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"/></svg>'
ICON_MENU = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>'


def code_blocks(body: str) -> str:
    """<pre class="code" data-label="X">raw</pre> -> escaped figure with copy button."""

    def repl(m):
        label = m.group(2)
        raw = m.group(3).strip("\n")
        # Strip common indentation so fragments can be indented.
        lines = raw.split("\n")
        indent = min((len(l) - len(l.lstrip()) for l in lines if l.strip()), default=0)
        raw = "\n".join(l[indent:] for l in lines)
        pre = f"<pre><code>{html.escape(raw, quote=False)}</code></pre>"
        btn = '<button type="button" class="copy">Copy</button>'
        if label:
            return f'<figure class="code"><figcaption><span>{label}</span>{btn}</figcaption>{pre}</figure>'
        return f'<figure class="code no-caption">{btn}{pre}</figure>'

    return re.sub(r'<pre class="code"( data-label="([^"]*)")?>(.*?)</pre>', repl, body, flags=re.S)


def head(title, description, path, base=None):
    url = SITE + ("" if path == "index.html" else path)
    base_tag = f'\n\t<base href="{base}">' if base else ""
    return f"""<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">{base_tag}
	<title>{html.escape(title)}</title>
	<meta name="description" content="{html.escape(description)}">
	{'<meta name="robots" content="noindex">' if path == "404.html" else f'<link rel="canonical" href="{url}">'}
	<meta name="theme-color" content="#f7f6fc" media="(prefers-color-scheme: light)">
	<meta name="theme-color" content="#14122a" media="(prefers-color-scheme: dark)">
	<meta property="og:type" content="website">
	<meta property="og:site_name" content="ServiceNow MCP">
	<meta property="og:title" content="{html.escape(title)}">
	<meta property="og:description" content="{html.escape(description)}">
	<meta property="og:url" content="{url}">
	<meta property="og:image" content="{SITE}assets/img/social-preview.jpg">
	<meta property="og:image:width" content="1200">
	<meta property="og:image:height" content="630">
	<meta property="og:image:alt" content="ServiceNow MCP">
	<meta name="twitter:card" content="summary_large_image">
	<meta name="twitter:image" content="{SITE}assets/img/social-preview.jpg">
	<link rel="icon" href="assets/img/logo.svg" type="image/svg+xml">
	<link rel="icon" href="assets/img/favicon-64.png" type="image/png" sizes="64x64">
	<link rel="apple-touch-icon" href="assets/img/apple-touch-icon.png">
	<link rel="preload" href="assets/fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
	<link rel="stylesheet" href="assets/css/site.css">
	<script>try{{var t=localStorage.getItem("theme");if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}}catch(e){{}}</script>
	<script src="assets/js/site.js" defer></script>
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
"""


def header(active):
    items = "".join(
        f'<li><a href="{href}"{" aria-current=\"page\"" if pid == active else ""}>{label}</a></li>'
        for pid, href, label in PAGES
    )
    return f"""<header class="site-header">
	<div class="wrap">
		<a class="brand" href="./"><img src="assets/img/logo.svg" alt="" width="28" height="25">ServiceNow MCP</a>
		<nav class="site-nav" id="site-nav" aria-label="Main"><ul>{items}</ul></nav>
		<div class="header-tools">
			<a class="icon-btn" href="{GH}" aria-label="ServiceNow MCP on GitHub">{ICON_GH}</a>
			<button type="button" class="icon-btn theme-toggle" aria-label="Switch theme">{ICON_SUN}{ICON_MOON}</button>
			<button type="button" class="icon-btn nav-toggle" aria-controls="site-nav" aria-expanded="false" aria-label="Menu">{ICON_MENU}</button>
		</div>
	</div>
</header>
"""


FOOTER = f"""<footer class="site-footer">
	<div class="wrap">
		<div>
			<p class="disclaimer"><strong>Unofficial.</strong> ServiceNow MCP is an independent open-source project. It is not affiliated with or endorsed by ServiceNow, Inc. ServiceNow is a trademark of ServiceNow, Inc.</p>
			<p>Version {VERSION}. Apache-2.0 licensed. Built by Prakhar Yadav and contributors.</p>
		</div>
		<ul>
			<li><a href="{GH}">GitHub</a></li>
			<li><a href="{NPM}">npm</a></li>
			<li><a href="{GH}/releases">Releases</a></li>
			<li><a href="{GH}/issues">Issues</a></li>
			<li><a href="{GH}/blob/main/LICENSE">License</a></li>
		</ul>
	</div>
</footer>
<div class="visually-hidden" role="status" aria-live="polite" id="copy-status"></div>
</body>
</html>
"""


def slug_toc(body):
    return re.findall(r'<h2 id="([^"]+)">(.*?)</h2>', body)


def docs_page(pid, fragment):
    title = DOC_TITLES[pid]
    m = re.search(r"<!--\s*description:\s*(.*?)\s*-->", fragment)
    description = m.group(1) if m else title
    body = code_blocks(fragment)
    toc = slug_toc(body)
    pages_nav = "".join(
        f'<li><a href="{href}"{" aria-current=\"page\"" if p == pid else ""}>{DOC_TITLES[p]}</a></li>'
        for p, href, _ in PAGES
    )
    toc_nav = "".join(f'<li><a href="#{i}">{re.sub("<[^>]+>", "", t)}</a></li>' for i, t in toc)
    idx = [p for p, _, _ in PAGES].index(pid)
    prev_l = (
        f'<a class="prev" href="{PAGES[idx-1][1]}"><small>Previous</small>{DOC_TITLES[PAGES[idx-1][0]]}</a>'
        if idx > 0
        else '<a class="prev" href="./"><small>Previous</small>Overview</a>'
    )
    next_l = (
        f'<a class="next" href="{PAGES[idx+1][1]}"><small>Next</small>{DOC_TITLES[PAGES[idx+1][0]]}</a>'
        if idx < len(PAGES) - 1
        else ""
    )
    path = dict((p, h) for p, h, _ in PAGES)[pid]
    return (
        head(f"{title} | ServiceNow MCP", description, path)
        + header(pid)
        + f"""<div class="wrap docs">
	<aside class="docs-side" aria-label="Documentation">
		<h2>Documentation</h2>
		<ul>{pages_nav}</ul>
		<div class="toc-block"><h2>On this page</h2><ul class="toc">{toc_nav}</ul></div>
	</aside>
	<main id="main" class="prose">
{body}
		<nav class="pager" aria-label="Pages">{prev_l}{next_l}</nav>
	</main>
</div>
"""
        + FOOTER
    )


def manifest_rows():
    rows = []
    for ts in TOOLSETS:
        name, blurb = TOOLSET_INFO[ts["id"]]
        tools = "".join(
            f'<li class="{"w" if t["mutates"] else "r"}"><code>{t["name"]}</code>'
            f'{"<span class=\"visually-hidden\"> (changes data)</span>" if t["mutates"] else ""}</li>'
            for t in ts["tools"]
        )
        rows.append(
            f'<tr><th scope="row">{name}<small><code>{ts["id"]}</code></small></th>'
            f'<td class="n">{len(ts["tools"])}</td>'
            f'<td><p>{blurb}</p><ul class="toolnames">{tools}</ul></td></tr>'
        )
    return "\n".join(rows)


def tools_reference():
    out = []
    for ts in TOOLSETS:
        name, blurb = TOOLSET_INFO[ts["id"]]
        out.append(f'<h2 id="ts-{ts["id"]}">{name}</h2>')
        out.append(
            f'<p>Toolset <code>{ts["id"]}</code>, {len(ts["tools"])} tool{"s" if len(ts["tools"]) != 1 else ""}. {blurb}</p>'
        )
        out.append('<div class="table-scroll"><table class="ref"><thead><tr><th scope="col">Tool</th><th scope="col">What it does</th></tr></thead><tbody>')
        for t in ts["tools"]:
            tags = ""
            if t["mutates"]:
                tags += '<span class="tag w">writes</span>'
            if t["requiresScripting"]:
                tags += '<span class="tag w">scripting</span>'
            params = ", ".join(
                f"<code>{p}</code>{'<span aria-label=\"required\" title=\"required\">*</span>' if p in t['required'] else ''}"
                for p in t["params"]
            )
            out.append(
                f'<tr id="{t["name"]}"><td><code>{t["name"]}</code></td>'
                f'<td><p>{SUMMARY[t["name"]]}{tags}</p>'
                f'<p class="params">Parameters: {params or "none"}</p></td></tr>'
            )
        out.append("</tbody></table></div>")
    return "\n".join(out)


def fill(text):
    n_write = sum(1 for ts in TOOLSETS for t in ts["tools"] if t["mutates"])
    return (
        text.replace("{{TOOL_COUNT}}", str(TOOL_COUNT))
        .replace("{{TOOLSET_COUNT}}", str(TOOLSET_COUNT))
        .replace("{{WRITE_COUNT}}", str(n_write))
        .replace("{{READ_COUNT}}", str(TOOL_COUNT - n_write))
        .replace("{{GH}}", GH)
        .replace("{{NPM}}", NPM)
    )


def main():
    readme = (REPO / "README.md").read_text()
    if f"{TOOL_COUNT} tools" not in readme:
        print(f"WARNING: README.md does not say '{TOOL_COUNT} tools'; update its count and toolsets table")
    frag = HERE / "fragments"
    # Index
    index = fill((frag / "index.html").read_text()).replace("<!--MANIFEST-->", manifest_rows())
    m = re.search(r"<!--\s*description:\s*(.*?)\s*-->", index)
    page = (
        head("ServiceNow MCP: connect AI assistants to ServiceNow", m.group(1), "index.html")
        + header("home")
        + code_blocks(index)
        + FOOTER
    )
    (OUT / "index.html").write_text(page)
    # Docs
    for pid, href, _ in PAGES:
        text = fill((frag / f"{pid}.html").read_text())
        if pid == "tools":
            text = text.replace("<!--TOOLS-->", tools_reference())
        has_pair = any(t["name"] == "pair_browser_extension" for ts in TOOLSETS for t in ts["tools"])
        text = text.replace(
            "<!--PAIRTOOL-->",
            "<p>You can also ask your assistant for a code: the <code>pair_browser_extension</code> tool returns one in the chat.</p>"
            if has_pair
            else "",
        )
        (OUT / href).write_text(docs_page(pid, text))
    # 404
    lost = fill((frag / "404.html").read_text())
    (OUT / "404.html").write_text(
        # <base> would send "#main" to the home page, so 404 has no skip link.
        head("Page not found | ServiceNow MCP", "This page does not exist.", "404.html", base="/servicenow-mcp/").replace('<a class="skip-link" href="#main">Skip to content</a>\n', "")
        + header("none")
        + lost
        + FOOTER
    )
    print(f"built {len(PAGES) + 2} pages, {TOOL_COUNT} tools in {TOOLSET_COUNT} toolsets")


main()
