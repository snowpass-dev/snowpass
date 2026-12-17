export const MAIN_HELP = `servicenow-mcp - MCP server for ServiceNow

Usage:
  servicenow-mcp [--transport stdio|http] [--host H] [--port N] [--path /mcp]
      Run the MCP server (default: stdio). Flags override SNC_MCP_TRANSPORT,
      SNC_MCP_HTTP_HOST, SNC_MCP_HTTP_PORT and SNC_MCP_HTTP_PATH.

  servicenow-mcp companion <command>
      Manage the local companion that stores browser-captured credentials,
      encrypted, for the "MCP Connector for ServiceNow" extension.
      Run "servicenow-mcp companion --help" for the commands.

  servicenow-mcp doctor [--json]
      Check the companion, its key storage, pairing and login service.

  servicenow-mcp --version
  servicenow-mcp --help
`;

export const COMPANION_HELP = `servicenow-mcp companion <command>

Commands:
  start [--foreground] [--port N] [--allow-host H]
                       Start the companion (in the background unless --foreground).
  stop                 Stop the running companion.
  restart              Stop and start it again (restarts the login service if it owns it).
  status [--json]      Show whether it runs, its key source, instances and pairings.
  pair [--label L]     Show a pairing code for the browser extension and wait for it.
  unpair --id ID | --all
                       Remove one paired extension, or all of them.
  install [--port N]   Start the companion at login (launchd, systemd --user, or an
                       experimental Windows Startup-folder launcher), so captures
                       work with no MCP client open.
  uninstall            Remove the login service.
  list [--json]        List stored instances (never secrets).
  forget <url>         Delete the stored credentials for one instance.
  rotate-key [--to keychain|file]
                       Re-encrypt the store under a new key; --to moves the key into
                       the OS keychain or the key file (keys never move on their own).
  reset --yes          Delete every stored credential and every pairing. Works with
                       the companion stopped too (e.g. when its key is unavailable).

Environment:
  SNC_COMPANION_PORT       Port (default 47600)
  SNC_COMPANION_HOME       Data directory (default: the per-user app data folder)
  SNC_COMPANION_AUTOSTART  false: the MCP never starts the companion itself
  SNC_COMPANION_KEYCHAIN   0: keep the key in a 0600 file instead of the OS keychain
  SNC_COMPANION_KEY / SNC_COMPANION_PASSPHRASE
                           Supply the store key yourself (base64 32 bytes / passphrase)
  SNC_BROWSER              Browser to open for sign-in (macOS: an app name for open -a)
`;
