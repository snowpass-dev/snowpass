# MCP Connector for ServiceNow

An unofficial Chrome extension (Manifest V3) that lets the
[servicenow-mcp](https://github.com/yadav-prakhar/servicenow-mcp) server use the
ServiceNow session you are already signed in to. It is not affiliated with or
endorsed by ServiceNow.

When the MCP server needs credentials for an instance, it tells the companion
(a small process running on your own machine at `http://127.0.0.1:47600`) that
it is about to sign in, then opens
`https://<instance>/login.do?sysparm_url=/snmcp_capture`. Once single sign-on
finishes, the extension reads that tab's session token and cookies and hands
them to the companion. Apart from the companion, the extension only talks to
that instance itself, to confirm the session (see
[How capture works](#how-capture-works)).

## Install (Load unpacked)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `extension/` folder.
3. Pin **MCP Connector** to the toolbar so you can see its badge.

Chrome 120 or newer is required. Other Chromium browsers that support
Manifest V3 work the same way.

## Pair with the companion

1. In a terminal run:

   ```sh
   npx -y @py-element/servicenow-mcp@latest companion pair
   ```

   This starts the companion if needed and prints a code such as
   `47600-K7QF-M2XD-9WRT` (the port, then 12 characters). The code expires
   after 5 minutes and works once. After too many wrong attempts the companion
   slows down, but the code keeps working if typed correctly.

2. Click the extension icon, paste the code and click **Pair**. The terminal
   then reports "Paired".

The companion keeps up to 5 paired browsers. Pairing a sixth replaces the one
that was used longest ago. Uninstalling the extension, or unpairing while the
companion is not running, leaves that pairing on the companion until it is
replaced this way or removed with `servicenow-mcp companion unpair --id ID`
(or `--all`).

If the popup says **Pairing rejected**, pair again. The message also names the
port, because a 401 can mean another program is listening there. Your stored
pairing is kept until a new one succeeds.

If the popup says the companion is not running, start it with
`npx -y @py-element/servicenow-mcp@latest companion start`. The MCP server
also starts it automatically when needed.

## Using it

- **Automatic:** when the MCP server opens the capture URL, sign in as usual.
  The tab closes itself once the session is captured.
- **Connect this tab:** on a signed-in instance page, open the popup and
  click **Connect this tab**. The tab stays open. The button is offered on
  `*.service-now.com` pages, on instances the companion already holds, and on
  sites you already gave access to; use **Add** for any other custom domain.
- **Add:** type an instance name (`acme`), host or URL into the field at the
  bottom of the popup and click **Add**. The extension asks for access to that
  site if needed, then opens the capture URL.
- **Refresh** re-captures an instance in a background tab. **Remove** deletes
  its stored credentials from the companion and can also revoke the
  extension's access to that site.
- `Connect <instance>?` rows appear when a tab reached the capture URL
  but nobody asked for a capture (see [Consent](#consent)). **Connect**
  captures it; **Ignore** drops the request.
- **Allow access** rows appear when the MCP server asked for a capture on a
  site the extension has no access to yet (custom domains).
- Chrome may close the popup while its site-access prompt is open. That is
  fine: the popup hands the action (Add, Refresh, Connect this tab, Connect)
  to the extension's service worker before asking, and the worker finishes it
  once you allow access.
- **Unpair** forgets the pairing here and on the companion.

A red **!** badge means a capture is waiting for you, a site needs access, or
a capture failed. Hover the icon for details, or open the popup. Every row can
be dismissed.

## Consent

Reaching the capture URL is not enough to capture: any web page can send a
tab there. The extension captures automatically only when one of these is
true:

1. The MCP server registered a **capture intent** for that instance with the
   companion just before opening the browser (valid for 10 minutes; a
   successful capture uses it up).
2. You asked for it in the popup (**Add**, **Refresh**, **Connect this tab**,
   or **Connect** on a request row). This is remembered for 10 minutes in
   session storage.
3. The companion already holds credentials for that instance and the tab is
   on the capture URL (a refresh of an instance you connected before).

In every other case nothing is read from the page: the extension shows a
`Connect <instance>?` row and the badge, and waits for your click. A
site the extension has no access to is ignored unless the MCP server asked
for it, so no page can make the popup ask you for access to its own site.

Only tabs the extension opened, or tabs that reached the capture URL under
case 1 or 2, are closed after a successful capture. Each tab is tracked on
its own. If a capture fails, the tab is no longer tracked and is never closed
later.

## How capture works

1. A tab allowed by [Consent](#consent) that loads the login bounce
   (`/login.do?sysparm_url=/snmcp_capture`, encoded or not) or the capture
   page itself is marked pending for 15 minutes; any further navigation in
   that tab extends it, up to 30 minutes in all. The tab is closed after a
   capture only within 15 minutes of being marked. The login bounce carries only an anonymous token, so
   nothing is captured there.
2. When the pending tab finishes loading a page on the same instance that is
   not a login, SSO, MFA or logout page, the extension reads `g_ck` from the
   page. If the page has none (the `/snmcp_capture` "page not found" page may
   not), it fetches `/navpage.do` from the same instance and reads `g_ck`
   there. It then confirms the token by calling
   `/api/now/ui/user/current_user` on the instance. A guest or rejected
   session does not count; a pending tab still signing in just keeps waiting.
3. It reads the instance's cookies with `chrome.cookies`: those for `/`
   (including HttpOnly, Secure and parent-domain cookies) plus any scoped to
   `/api` paths, because the MCP server calls the REST API. Partitioned
   cookies are not included.
4. It sends the token, cookies and user name to the companion and closes the
   tab if allowed. If no token appears after five tries, the badge shows the
   failure and the tab stays open. A tab closed during a capture is not
   reported as a failure.

There are no content scripts. The service worker watches tab URL and load
events (title and favicon changes are ignored at once) and runs a short script in
the instance page only for a pending tab or when you click Connect.

Incognito windows are not supported: the extension is marked
`"incognito": "not_allowed"` and ignores incognito tabs.

Local development instances must be served from `http://localhost`; other
`http://` addresses are not accepted.

## Permissions

| Permission | Why |
| --- | --- |
| `tabs` | See when a tab reaches the capture URL or finishes signing in, including on custom domains the extension has no site access to yet, and read the active tab's address for **Connect this tab**. Chrome shows this as "Read your browsing history". Tab addresses are only checked in memory and never stored or sent anywhere, except the instance address of a capture you allow. |
| `scripting` | Read the session token (`g_ck`) from the instance page. |
| `cookies` | Read the instance's session cookies to hand to the companion. |
| `storage` | Keep the pairing and short-lived capture state. |
| `http://127.0.0.1/*` | Talk to the companion on your machine. |
| `https://*.service-now.com/*` | Capture from standard ServiceNow instances. |
| Optional `https://*/*`, `http://localhost/*` | Asked for one site at a time, only when you add an instance on a custom domain or a local development instance. |

## Privacy

- Session data goes only to the companion at `http://127.0.0.1:<port>` on your
  own machine. Nothing leaves the machine.
- Requests to the companion are signed with a key derived from the pairing,
  and the companion proves every answer with the same key, so a program that
  takes over the port learns nothing and cannot fake answers. The session
  token and cookies are encrypted (AES-256-GCM) inside those requests.
- No analytics, telemetry, crash reporting or remote code.
- The extension stores only the pairing (port, pairing secret, pairing id) in
  `chrome.storage.local`. Session tokens and cookies are not kept by the
  extension; the companion stores them encrypted.
- Tokens and cookies are never logged.

See [PRIVACY.md](PRIVACY.md) for the full policy.

## Development

No build step and no dependencies. Tests use the repository's vitest:

```sh
npx vitest run --root extension
```

After editing, click the reload icon on the extension's card in
`chrome://extensions`.
