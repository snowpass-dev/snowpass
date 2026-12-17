import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { MockAgent, setGlobalDispatcher } from "undici";
import { createServer } from "../../src/server/index.js";

const dispatcher = new MockAgent();
dispatcher.disableNetConnect();
const origin = new URL(process.env.SNOWPASS_BASE_URL || "http://127.0.0.1:1");
if (origin.hostname !== "127.0.0.1") {
	throw new Error("The stdio fixture only permits loopback ServiceNow requests");
}
dispatcher.enableNetConnect(origin.host);
setGlobalDispatcher(dispatcher);

const server = createServer();
let closing = false;
async function close(): Promise<void> {
	if (closing) return;
	closing = true;
	await server.close();
	await dispatcher.close();
	process.exit(0);
}

process.stdin.once("end", () => void close());
process.once("SIGTERM", () => void close());
process.once("SIGINT", () => void close());
await server.connect(new StdioServerTransport());
