# Privacy policy: MCP Connector for ServiceNow

Last updated: 2026-12-17

MCP Connector for ServiceNow ("the extension") is an unofficial tool that is
not affiliated with or endorsed by ServiceNow. It connects the ServiceNow
sessions you are signed in to with the servicenow-mcp companion, a program you
run on your own computer.

## When the extension acts

The extension reads session data from an instance only when:

- the servicenow-mcp server on your computer asked the companion for a
  capture of that instance just before it opened the browser, or
- you asked for it in the extension's popup (Add, Refresh, Connect this tab,
  or Connect on a request row), or
- the companion already holds credentials for that instance (you connected it
  before) and the tab is on the extension's capture address.

If a page sends a tab to the capture address in any other case, the extension
reads nothing and only shows a "Connect <instance>?" request in its popup.
Incognito windows are not supported and are ignored.

## What the extension handles

For an instance it acts on as described above, the extension reads:

- the session token the instance exposes (`g_ck`), from the page or, if the
  page has none, from the instance's own `/navpage.do`,
- the instance's cookies that apply to its pages and its REST API,
- your user name on that instance, as returned by the instance itself.

To notice capture tabs, the extension sees the address of tabs as they load
(the `tabs` permission). Addresses are checked in memory and are not stored,
logged or sent anywhere. Only the address of an instance it acts on, and of
a "Connect <instance>?" request, is kept, in session storage that Chrome
clears when the browser closes.

## Where it goes

This data is sent only to the companion at `http://127.0.0.1:<port>`, the
loopback address of your own computer. Every request is signed with a key set
up when you paired the extension, the companion proves each answer with the
same key, and the token and cookies are encrypted (AES-256-GCM) inside the
request. Nothing is sent to the developer, to ServiceNow beyond the instance
you are already using, or to any other party. Nothing leaves your machine.

## What is stored

- In the extension: the pairing details (the companion's port, a pairing
  secret and a pairing id), in Chrome's local extension storage. In session
  storage, which Chrome clears when the browser closes: short-lived capture
  state (instance addresses, outcomes, pending requests; no secrets).
- In the companion: the captured token and cookies, encrypted on disk. The
  companion's own documentation describes how to inspect or delete them
  (`servicenow-mcp companion forget <url>` or `companion reset`).

Removing an instance in the popup deletes its credentials from the companion.
Unpairing removes the pairing from the extension and, if the companion is
running, from the companion. Uninstalling the extension, or unpairing while
the companion is not running, removes only the extension's copy: the
companion keeps that pairing until it is replaced (the companion keeps at
most 5 and replaces the one used longest ago) or removed with
`servicenow-mcp companion unpair`.

## What it does not do

- No analytics, telemetry, advertising or tracking.
- No selling or sharing of data.
- No remote code; all code ships in the extension package.
- No reading of page content other than the instance tabs it acts on as
  described above.

## Permissions

Permissions are used only for the purpose above. Access to sites outside
`*.service-now.com` is requested one site at a time, when you add that site
or when the servicenow-mcp server asked for a capture there.

## Contact

Questions or issues: https://github.com/yadav-prakhar/servicenow-mcp/issues
