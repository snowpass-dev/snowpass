// ServiceNow MCP site: theme, navigation, copy buttons, tabs, routing demo.
(() => {
	const root = document.documentElement;

	// Theme toggle. The initial theme is set by the inline script in <head>.
	const toggle = document.querySelector(".theme-toggle");
	if (toggle) {
		const current = () =>
			root.dataset.theme ||
			(matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
		const label = () =>
			toggle.setAttribute(
				"aria-label",
				current() === "dark" ? "Switch to light theme" : "Switch to dark theme"
			);
		label();
		toggle.addEventListener("click", () => {
			const next = current() === "dark" ? "light" : "dark";
			root.dataset.theme = next;
			try {
				localStorage.setItem("theme", next);
			} catch {}
			label();
		});
	}

	// Mobile navigation.
	const navToggle = document.querySelector(".nav-toggle");
	const nav = document.getElementById("site-nav");
	if (navToggle && nav) {
		navToggle.addEventListener("click", () => {
			const open = nav.classList.toggle("open");
			navToggle.setAttribute("aria-expanded", String(open));
		});
		document.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && nav.classList.contains("open")) {
				nav.classList.remove("open");
				navToggle.setAttribute("aria-expanded", "false");
				navToggle.focus();
			}
		});
	}

	// Copy buttons. Each button copies the text of the element named by data-copy,
	// or the <pre> in its own code block.
	const live = document.getElementById("copy-status");
	document.addEventListener("click", async (e) => {
		const btn = e.target.closest(".copy");
		if (!btn) return;
		const target = btn.dataset.copy
			? document.getElementById(btn.dataset.copy)
			: btn.closest(".code")?.querySelector("pre");
		if (!target) return;
		const text = target.innerText.replace(/\n$/, "");
		try {
			await navigator.clipboard.writeText(text);
			btn.dataset.state = "copied";
			btn.textContent = "Copied";
			if (live) live.textContent = "Copied to clipboard";
		} catch {
			btn.textContent = "Press Ctrl+C";
			const range = document.createRange();
			range.selectNodeContents(target);
			const sel = getSelection();
			sel.removeAllRanges();
			sel.addRange(range);
		}
		setTimeout(() => {
			btn.textContent = "Copy";
			delete btn.dataset.state;
			if (live) live.textContent = "";
		}, 1800);
	});

	// Tabs (WAI-ARIA tabs pattern, automatic activation).
	document.querySelectorAll(".tabs").forEach((tabs) => {
		const buttons = [...tabs.querySelectorAll('[role="tab"]')];
		const select = (btn, focus) => {
			buttons.forEach((b) => {
				const on = b === btn;
				b.setAttribute("aria-selected", String(on));
				b.tabIndex = on ? 0 : -1;
				document.getElementById(b.getAttribute("aria-controls")).hidden = !on;
			});
			if (focus) btn.focus();
		};
		buttons.forEach((btn, i) => {
			btn.addEventListener("click", () => select(btn, false));
			btn.addEventListener("keydown", (e) => {
				let j = null;
				if (e.key === "ArrowRight") j = (i + 1) % buttons.length;
				if (e.key === "ArrowLeft") j = (i - 1 + buttons.length) % buttons.length;
				if (e.key === "Home") j = 0;
				if (e.key === "End") j = buttons.length - 1;
				if (j !== null) {
					e.preventDefault();
					select(buttons[j], true);
				}
			});
		});
		// Deep link: #install-vscode selects that tab.
		const fromHash = buttons.find((b) => "#" + b.id === location.hash);
		if (fromHash) select(fromHash, false);
	});

	// Hero routing demo.
	const router = document.querySelector(".router");
	if (router) {
		const routes = {
			dev: {
				line: '"instanceUrl": "https://acme-dev.service-now.com",',
				count: "37",
				instance: "acme-dev.service-now.com",
				auth: "Your browser session, from the MCP Connector extension"
			},
			test: {
				line: '"instanceUrl": "https://acme-test.service-now.com",',
				count: "12",
				instance: "acme-test.service-now.com",
				auth: "Your browser session, from the MCP Connector extension"
			},
			default: {
				line: null,
				count: "4",
				instance: "SNC_BASE_URL (the default instance)",
				auth: "Basic, token or OAuth credentials from your MCP config"
			}
		};
		const lineEl = router.querySelector(".route");
		const out = {
			count: router.querySelector("[data-out=count]"),
			instance: router.querySelector("[data-out=instance]"),
			auth: router.querySelector("[data-out=auth]")
		};
		const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
		router.addEventListener("change", (e) => {
			const r = routes[e.target.value];
			if (!r) return;
			router.dataset.target = e.target.value;
			if (r.line) {
				lineEl.textContent = r.line;
				lineEl.classList.remove("omitted");
			} else {
				lineEl.textContent = "// instanceUrl omitted";
				lineEl.classList.add("omitted");
			}
			for (const k of Object.keys(out)) out[k].textContent = r[k];
			if (!reduce) {
				const dl = router.querySelector(".router-result");
				dl.classList.remove("flash");
				void dl.offsetWidth;
				dl.classList.add("flash");
			}
		});
	}
})();
