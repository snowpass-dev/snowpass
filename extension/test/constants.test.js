import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as constants from '../lib/constants.js';

const repoFile = (rel) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));

describe('contract constants', () => {
  it('match the companion contract', () => {
    expect(constants.DEFAULT_COMPANION_PORT).toBe(47600);
    expect(constants.CAPTURE_PATH).toBe('/snmcp_capture');
    expect(constants.CONTRACT_VERSION).toBe(3);
    expect(constants.SCHEMA_VERSION).toBe(3);
    expect(constants.EXT_TOKEN_PREFIX).toBe('snmcp_ext_');
    expect(constants.MCP_TOKEN_PREFIX).toBe('snmcp_mcp_');
    expect(constants.SERVICE_NAME).toBe('servicenow-mcp-companion');
    expect(constants.COMPANION_HOST).toBe('127.0.0.1');
  });

  it('CAPTURE_PATH equals the server constant', async () => {
    const server = await import(repoFile('src/auth/capturePath.ts'));
    expect(constants.CAPTURE_PATH).toBe(server.CAPTURE_PATH);
  });

  const companionConstants = repoFile('src/companion/constants.ts');
  it.skipIf(!existsSync(companionConstants))('match src/companion/constants.ts', async () => {
    const server = await import(companionConstants);
    for (const name of ['DEFAULT_COMPANION_PORT', 'CAPTURE_PATH', 'CONTRACT_VERSION', 'SERVICE_NAME']) {
      expect(server, name).toHaveProperty(name);
      expect(constants[name], name).toBe(server[name]);
    }
    // Token prefixes may be exported under either naming; both values must appear.
    const values = Object.values(server);
    expect(values).toContain(constants.EXT_TOKEN_PREFIX);
    expect(values).toContain(constants.MCP_TOKEN_PREFIX);
  });
});
