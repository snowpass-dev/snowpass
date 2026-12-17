import { copyFile, mkdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const destination = new URL("dist/auth/contracts/", root);
await mkdir(destination, { recursive: true });
await copyFile(
	new URL("src/auth/contracts/credential-store-v3.json", root),
	new URL("credential-store-v3.json", destination)
);
