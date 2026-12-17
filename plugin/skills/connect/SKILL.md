---
name: connect
description: Set up servicenow-mcp so Claude can reach a ServiceNow instance. Walks the user through installing the MCP Connector browser extension, pairing it with the local companion, and connecting a first instance. Use when the user asks to connect, sign in to, pair or set up a ServiceNow instance, or when a ServiceNow tool fails because no credentials are available.
---

# Connect servicenow-mcp to a ServiceNow instance

servicenow-mcp is an unofficial project, not affiliated with ServiceNow. It can reach an instance in two ways. Ask the user which one they want if it is not clear:

- **Browser sign-in (recommended, works with SSO and many instances).** The MCP Connector browser extension hands the session the user is already signed in with to a small companion process on their machine. No password is stored in Claude Code.
- **Fixed credentials for one default instance.** The plugin's `instance_url`, `username` and `password` options (set through `/plugin` or `/config`). Use this for a personal developer instance with basic auth. Setting only `instance_url` also works: calls without `instanceUrl` then use the browser session the extension stored for that instance.

Run each command yourself with the Bash tool when you can, show the output, and wait for the user where a step needs their browser. The CLI is the same npm package the plugin runs:

```sh
npx -y @py-element/servicenow-mcp@latest <command>
```

Call this `servicenow-mcp` below. If the user installed it globally (`npm i -g @py-element/servicenow-mcp`), plain `servicenow-mcp` works too.

## 1. Check what is already set up

Run `servicenow-mcp doctor`. It reports the Node version, whether the companion is running (and why its last start failed, if it did), how many browser pairings exist and how many instances have stored credentials. `servicenow-mcp companion list` names those instances. Skip the steps that are already done.

## 2. Install the MCP Connector extension

The extension needs Chrome 120 or later (or another Chromium browser with Manifest V3).

- If it is listed in the Chrome Web Store, install it from there.
- Otherwise download `mcp-connector-<version>.zip` from the latest release at https://github.com/yadav-prakhar/servicenow-mcp/releases, unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the unzipped folder.

Ask the user to pin **MCP Connector** to the toolbar, then continue.

## 3. Pair the extension with the companion

Run:

```sh
servicenow-mcp companion pair
```

It starts the companion if it is not running and prints a code such as `47600-K7QF-M2XD-9WRT`. The first number is the companion's port, followed by 12 characters. The code works once and expires after 5 minutes. A mistyped code does not use it up; after several wrong tries the companion slows down, but the right code still pairs.

Tell the user to click the extension icon, paste the code and click **Pair**. The command reports "Paired" when it succeeds. If the code expired, run the command again.

If the `pair_browser_extension` tool is available in this session, you can call it instead to get a code in chat. It does not wait for the user; call `list_instances` afterwards.

The companion keeps up to 5 paired browsers; pairing a sixth replaces the one used longest ago.

Optional: `servicenow-mcp companion install` registers the companion to start at login (launchd on macOS, a systemd user unit on Linux, an experimental Startup-folder launcher on Windows). Without it the MCP server starts the companion when needed.

## 4. Connect an instance

Pick one:

- In a browser tab signed in to the instance, open the extension popup and click **Connect this tab**.
- In the popup, type the instance name (`acme`), host or URL into the field at the bottom and click **Add**. For a custom domain the extension asks for access to that site first.
- Or call `reauthenticate_instance` with `instanceUrl` set, for example `https://acme.service-now.com`. It opens the instance's sign-in page in the browser; the user signs in as usual and the tab closes once the session is captured. It waits up to 45 seconds. Any tool that reads the instance, such as `get_me`, does the same when no credentials are stored and waits up to 3 minutes. (`get_instance_info` never opens a browser: without stored credentials it returns a hint instead.)

Then call `get_instance_info` with that `instanceUrl` to confirm the connection, and `list_instances` to show every instance with stored credentials.

## Troubleshooting

- **Tool times out waiting for sign-in:** check the extension badge. A red `!` means the site needs access (click **Allow access** in the popup) or the capture failed. Open the popup for details.
- **Companion not running:** `servicenow-mcp companion start`, then `servicenow-mcp companion status`. If it refuses to start, `doctor` shows why. When the store key is gone (for example the keychain entry was deleted), the companion will not start until the key is back; `servicenow-mcp companion reset --yes` deletes the stored sessions and pairings instead (it works with the companion stopped), and the user then pairs again. Ask before running it.
- **Port already in use:** `servicenow-mcp companion start --port <n>`, then pair again so the extension learns the new port.
- **"Port … is held by a process that is not your companion":** another program answers on the companion port. Nothing was sent to it. Stop that program, or use another port as above and set `SNC_COMPANION_PORT` for the MCP server too.
- **Popup says "Pairing rejected":** the pairing was removed or replaced. Run `servicenow-mcp companion pair` and pair again.
- **Popup shows "Connect <instance>?":** a tab reached the capture page without a request from the MCP server or the user. Tell the user to click **Connect** only if they meant to connect that instance.
- **Session expired or wrong user:** call `reauthenticate_instance` for that instance, or click **Refresh** next to it in the popup.
- **Several Chrome profiles:** each profile needs its own pairing. The most recent capture for an instance wins.

Never ask the user to paste a password, session cookie or token into the chat.
