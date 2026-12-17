/**
 * The page on a ServiceNow instance that makes the MCP Connector for ServiceNow
 * browser extension capture that instance's session and hand it to the
 * companion. The extension matches this exact path, so every place that opens
 * or names the capture page must use this constant.
 */
export const CAPTURE_PATH = "/snmcp_capture";
