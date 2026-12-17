import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  CompanionError,
  b64urlDecode,
  b64urlEncode,
  createCompanionClient,
  deriveAuthKey,
  deriveSealKey,
  pairingCodeProof,
  pairingResponseProof,
  pairingSealKey,
  parsePairingCode,
  requestStringToSign,
  responseProof,
  seal,
  sha256Hex,
  signRequest,
  unseal,
  validateCaptureIntents,
  validateHealth,
  validateInstanceList,
  validatePairingComplete,
  validateWriteResponse,
} from '../lib/companion.js';
// The companion's own node:crypto implementation: the fake companion below
// answers with it, so every client test is also a cross-implementation test.
import * as node from '../../src/companion/protocol.ts';
import { jsonResponse } from './chromeStub.js';

const vectors = JSON.parse(
  readFileSync(new URL('../../src/companion/__fixtures__/protocol-vectors.json', import.meta.url), 'utf8'),
);
const bytes = (b64) => b64urlDecode(b64);
const O = 'https://acme.service-now.com';
const EXT_TOKEN = 'snmcp_ext_secretSECRETsecret0123456789abcdefghijk';
const PAIRING = { port: 47600, token: EXT_TOKEN, pairingId: 'pair-1' };

describe('protocol vectors (WebCrypto)', () => {
  it('derives authKey and sealKey', async () => {
    for (const key of vectors.keys) {
      const authKey = await deriveAuthKey(key.token);
      expect(b64urlEncode(authKey)).toBe(key.authKey);
      expect(b64urlEncode(await deriveSealKey(authKey))).toBe(key.sealKey);
    }
  });

  it('hashes the empty body', async () => {
    expect(await sha256Hex('')).toBe(vectors.emptyBodySha256);
  });

  it('signs requests (percent-encoded query and empty body included)', async () => {
    for (const v of vectors.requests) {
      const authKey = await deriveAuthKey(v.token);
      expect(await requestStringToSign(v)).toBe(v.stringToSign);
      expect(await signRequest(authKey, v)).toBe(v.sig);
    }
  });

  it('computes response proofs', async () => {
    for (const v of vectors.responses) {
      expect(await responseProof(await deriveAuthKey(v.token), v.nonce, v.status, v.body)).toBe(v.proof);
    }
  });

  it('seals and unseals', async () => {
    for (const v of vectors.sealed) {
      const sealKey = await deriveSealKey(await deriveAuthKey(v.token));
      expect(await seal(sealKey, v.aad, v.plaintext, bytes(v.iv))).toBe(v.sealed);
      expect(await unseal(sealKey, v.aad, v.sealed)).toBe(v.plaintext);
      await expect(unseal(sealKey, `${v.aad}x`, v.sealed)).rejects.toMatchObject({ code: 'bad_response' });
    }
  });

  it('reproduces the pairing bootstrap', async () => {
    const p = vectors.pairing;
    expect(parsePairingCode(p.printed)).toEqual({ port: p.port, code: p.code12 });
    expect(await pairingCodeProof(p.code12, p.clientNonce)).toBe(p.codeProof);
    const sealKey = await pairingSealKey(p.code12, p.clientNonce);
    expect(b64urlEncode(sealKey)).toBe(p.sealKey);
    expect(await seal(sealKey, p.pairingId, p.token, bytes(p.iv))).toBe(p.sealedToken);
    expect(await unseal(sealKey, p.pairingId, p.sealedToken)).toBe(p.token);
    expect(await pairingResponseProof(p.code12, p.clientNonce, p.responseStatus, p.responseBody)).toBe(p.responseProof);
  });

  it('normalizes pair codes exactly like the companion', () => {
    for (const v of vectors.codeNormalization) {
      expect(parsePairingCode(v.input), v.input).toEqual(v.code12 === null ? null : { port: v.port, code: v.code12 });
    }
    expect(parsePairingCode(null)).toBeNull();
  });

  it('base64url decoding is strict', () => {
    expect(b64urlDecode('AAE')).toEqual(new Uint8Array([0, 1]));
    for (const bad of ['AA=E', 'A+/=', 'A', 'AAF']) expect(b64urlDecode(bad), bad).toBeNull();
  });
});

describe('response validation', () => {
  it('health requires the service name and contract 3', () => {
    expect(validateHealth({ service: 'servicenow-mcp-companion', version: '1.0.0', contractVersion: 3, managedBy: 'spawn' })).toMatchObject({ version: '1.0.0' });
    expect(() => validateHealth({ service: 'other', version: '1', contractVersion: 3 })).toThrow(CompanionError);
    expect(() => validateHealth({ service: 'servicenow-mcp-companion', version: '1', contractVersion: 2 })).toThrow(/contract/);
  });

  it('pairing completion carries only a sealed token', () => {
    const ok = { success: true, pairingId: 'p', sealedToken: 'abc', contractVersion: 3 };
    expect(validatePairingComplete(ok)).toEqual({ pairingId: 'p', sealedToken: 'abc' });
    expect(() => validatePairingComplete({ ...ok, token: 'snmcp_ext_x' })).toThrow();
    expect(() => validatePairingComplete({ ...ok, sealedToken: '' })).toThrow();
    expect(() => validatePairingComplete({ ...ok, contractVersion: 4 })).toThrow();
  });

  it('write response must match exactly and echo the origin', () => {
    const ok = { success: true, schemaVersion: 3, instanceUrl: O, generationId: 'g1' };
    expect(validateWriteResponse(ok, O)).toEqual({ instanceUrl: O, generationId: 'g1' });
    expect(() => validateWriteResponse({ ...ok, instanceUrl: 'https://x.service-now.com' }, O)).toThrow();
    expect(() => validateWriteResponse({ ...ok, schemaVersion: 2 }, O)).toThrow();
    expect(() => validateWriteResponse({ ...ok, generationId: '' }, O)).toThrow();
    expect(() => validateWriteResponse({ ...ok, token: 't' }, O)).toThrow();
    expect(() => validateWriteResponse(null, O)).toThrow();
  });

  it('instance list rejects entries that carry secrets', () => {
    const entry = { instanceUrl: O, credentialPresent: true, lastVerification: null, lastCapturedAt: '2026-12-16T10:00:00.000Z', userName: 'admin' };
    const body = { success: true, schemaVersion: 3, serverTime: '2026-12-16T10:00:00.000Z', instances: [entry] };
    expect(validateInstanceList(body)).toEqual([entry]);
    for (const extra of [{ token: 'x' }, { cookie: 'x' }, { sealed: 'x' }]) {
      expect(() => validateInstanceList({ ...body, instances: [entry, { ...entry, ...extra }] })).toThrow();
    }
    expect(() => validateInstanceList({ ...body, schemaVersion: 2 })).toThrow();
  });

  it('instance list skips unreadable entries and keeps the rest', () => {
    const entry = { instanceUrl: O, credentialPresent: true, lastVerification: null, lastCapturedAt: null, userName: null };
    const body = { success: true, schemaVersion: 3, serverTime: '2026-12-16T10:00:00.000Z' };
    for (const bad of [{ credentialPresent: 'yes' }, { lastVerification: { result: 'maybe' } }, { instanceUrl: '' }, { userName: 7 }]) {
      expect(validateInstanceList({ ...body, instances: [{ ...entry, ...bad }, entry, null] })).toEqual([entry]);
    }
  });

  it('capture intents are origins with an expiry; bad entries are dropped one by one (re-review M3)', () => {
    const intent = { instanceUrl: O, expiresAt: '2026-12-16T10:10:00.000Z' };
    expect(validateCaptureIntents({ success: true, intents: [intent] })).toEqual([intent]);
    const drop = (bad) => validateCaptureIntents({ success: true, intents: [bad, intent] });
    // Loopback http instances the companion accepts but this extension does not capture.
    expect(drop({ ...intent, instanceUrl: 'http://127.0.0.1:8080' })).toEqual([intent]);
    expect(drop({ ...intent, instanceUrl: 'http://[::1]:8080' })).toEqual([intent]);
    expect(drop({ ...intent, instanceUrl: `${O}/x` })).toEqual([intent]);
    expect(drop({ instanceUrl: O })).toEqual([intent]);
    expect(drop({ ...intent, expiresAt: 'soon' })).toEqual([intent]);
    expect(drop(null)).toEqual([intent]);
    // Unknown extra fields do not make an otherwise good intent unreadable.
    expect(validateCaptureIntents({ success: true, intents: [{ ...intent, extra: 1 }] })).toEqual([intent]);
    // The envelope itself is still checked exactly.
    expect(() => validateCaptureIntents({ success: true })).toThrow();
    expect(() => validateCaptureIntents({ success: true, intents: [], extra: 1 })).toThrow();
    expect(() => validateCaptureIntents({ success: false, intents: [] })).toThrow();
  });
});

/**
 * A fake companion speaking the protocol with the node implementation.
 * `handler({ method, path, body, secrets })` returns { status, body }.
 */
function fakeCompanion(handler, { token = EXT_TOKEN, prove = true, forgeProof = false } = {}) {
  const authKey = node.deriveAuthKey(token);
  const sealKey = node.deriveSealKey(authKey);
  const received = [];
  const fetchImpl = vi.fn(async (url, init) => {
    received.push({ url, init });
    const parsed = new URL(url);
    const target = parsed.pathname + parsed.search;
    const parts = node.parseAuthorization(init.headers.Authorization);
    const body = init.body ?? '';
    if (!parts || !node.verifyRequestSignature(authKey, { method: init.method, target, ts: parts.ts, nonce: parts.nonce, body }, parts.sig)) {
      return new Response(JSON.stringify({ success: false, error: { code: 'unauthorized', message: 'x' } }), { status: 401 });
    }
    const json = body ? JSON.parse(body) : null;
    const secrets = json?.sealed ? node.unsealSecrets(sealKey, parts.nonce, json.sealed) : null;
    const result = handler({ method: init.method, path: target, body: json, secrets, nonce: parts.nonce });
    const text = JSON.stringify(result.body);
    const headers = { 'content-type': 'application/json' };
    if (prove) headers['x-snmcp-proof'] = forgeProof ? node.b64url(new Uint8Array(32)) : node.responseProof(authKey, parts.nonce, result.status ?? 200, text);
    return new Response(text, { status: result.status ?? 200, headers });
  });
  return { fetchImpl, received, authKey };
}

function client(fetchImpl, pairing = PAIRING) {
  return createCompanionClient({ getPairing: async () => pairing, fetchImpl, timeoutMs: 50 });
}

const writeOk = () => ({ body: { success: true, schemaVersion: 3, instanceUrl: O, generationId: 'g1' } });

describe('companion client', () => {
  it('signs requests and seals the session: no token or cookie ever crosses the socket in the clear', async () => {
    let seen;
    const fake = fakeCompanion((req) => {
      seen = req;
      return writeOk();
    });
    const result = await client(fake.fetchImpl).writeCredential({ instanceUrl: O, token: 'REAL_G_CK', cookie: 'JSESSIONID=REALSESSION', userName: 'admin' });
    expect(result).toEqual({ instanceUrl: O, generationId: 'g1' });
    const [{ url, init }] = fake.received;
    expect(url).toBe('http://127.0.0.1:47600/mcp/credentials/instance');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('omit');
    expect(init.headers.Authorization).toMatch(/^SNMCP-HMAC id=pair-1, ts=\d+, nonce=[A-Za-z0-9_-]{22}, sig=[A-Za-z0-9_-]{43}$/);
    const wire = JSON.stringify(init);
    for (const secret of ['REAL_G_CK', 'REALSESSION', EXT_TOKEN]) expect(wire).not.toContain(secret);
    expect(Object.keys(JSON.parse(init.body)).sort()).toEqual(['instanceUrl', 'sealed', 'userName']);
    expect(seen.secrets).toEqual({ token: 'REAL_G_CK', cookie: 'JSESSIONID=REALSESSION' });
  });

  it('seals a null cookie when none was found and never sends generationId', async () => {
    let seen;
    const fake = fakeCompanion((req) => {
      seen = req;
      return writeOk();
    });
    await client(fake.fetchImpl).writeCredential({ instanceUrl: O, token: 'tok', cookie: '' });
    expect(seen.body).toEqual({ instanceUrl: O, sealed: expect.any(String) });
    expect(seen.secrets).toEqual({ token: 'tok', cookie: null });
  });

  it('a port squatter that echoes a success without a proof is not trusted', async () => {
    const squatter = vi.fn(async () => jsonResponse(200, { success: true, schemaVersion: 3, instanceUrl: O, generationId: 'g1' }));
    await expect(client(squatter).writeCredential({ instanceUrl: O, token: 'REAL_G_CK', cookie: 'JSESSIONID=REAL' })).rejects.toMatchObject({ code: 'companion_untrusted' });
    const sent = JSON.stringify(squatter.mock.calls[0][1]);
    for (const secret of ['REAL_G_CK', 'JSESSIONID=REAL', EXT_TOKEN]) expect(sent).not.toContain(secret);

    const forged = fakeCompanion(writeOk, { forgeProof: true });
    await expect(client(forged.fetchImpl).writeCredential({ instanceUrl: O, token: 't' })).rejects.toMatchObject({ code: 'companion_untrusted' });
    const otherKey = fakeCompanion(writeOk, { token: 'snmcp_ext_someoneElse0123456789abcdefghijklmnop' });
    await expect(client(otherKey.fetchImpl).listInstances()).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('a 401 reads as "pairing rejected, or another program holds the port"', async () => {
    const noBody = vi.fn(async () => jsonResponse(401));
    const error = await client(noBody).listInstances().catch((e) => e);
    expect(error).toMatchObject({ code: 'unauthorized', status: 401 });
    expect(error.message).toMatch(/re-pair.*port 47600/);
  });

  it('a 503 starting is reported as starting, other unproven errors as untrusted', async () => {
    const starting = vi.fn(async () => jsonResponse(503, { success: false, error: { code: 'starting', message: 'x' } }));
    await expect(client(starting).listInstances()).rejects.toMatchObject({ code: 'starting' });
    const fake404 = vi.fn(async () => jsonResponse(404, { success: false, error: { code: 'not_found', message: 'x' } }));
    await expect(client(fake404).listInstances()).rejects.toMatchObject({ code: 'companion_untrusted' });
  });

  it('maps proven error envelopes, network failures and timeouts', async () => {
    const proven = fakeCompanion(() => ({ status: 409, body: { success: false, error: { code: 'stale_generation', message: 'x' } } }));
    await expect(client(proven.fetchImpl).listInstances()).rejects.toMatchObject({ code: 'stale_generation', status: 409 });

    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(client(down).health()).rejects.toMatchObject({ code: 'unreachable' });

    const hang = vi.fn((_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    await expect(client(hang).health(47600)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('refuses non-origin instance URLs before sending', async () => {
    const fetchImpl = vi.fn();
    await expect(client(fetchImpl).writeCredential({ instanceUrl: `${O}/x`, token: 't' })).rejects.toMatchObject({ code: 'bad_instance' });
    await expect(client(fetchImpl).writeCredential({ instanceUrl: 'http://acme.com', token: 't' })).rejects.toMatchObject({ code: 'bad_instance' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('requires a pairing for authenticated routes', async () => {
    const fetchImpl = vi.fn();
    await expect(client(fetchImpl, null).listInstances()).rejects.toMatchObject({ code: 'not_paired' });
    await expect(client(fetchImpl, null).getCaptureIntents()).rejects.toMatchObject({ code: 'not_paired' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('deletes by a percent-encoded instanceUrl query that is signed verbatim', async () => {
    let path;
    const fake = fakeCompanion((req) => {
      path = req.path;
      return { body: { success: true, instanceUrl: O, deleted: true } };
    });
    expect(await client(fake.fetchImpl).deleteInstance(O)).toEqual({ deleted: true });
    expect(fake.received[0].url).toBe(`http://127.0.0.1:47600/mcp/credentials/instance?instanceUrl=${encodeURIComponent(O)}`);
    expect(path).toBe(`/mcp/credentials/instance?instanceUrl=${encodeURIComponent(O)}`);
    expect(fake.received[0].init.method).toBe('DELETE');
  });

  it('reads capture intents and status', async () => {
    const intents = [{ instanceUrl: O, expiresAt: '2026-12-16T10:10:00.000Z' }];
    const fake = fakeCompanion((req) =>
      req.path === '/companion/capture-intents'
        ? { body: { success: true, intents } }
        : { body: { success: true, serverTime: '2026-12-16T10:00:00.000Z', keySource: 'file', storeRecovered: false, instanceCount: 1, pairings: [] } },
    );
    expect(await client(fake.fetchImpl).getCaptureIntents()).toEqual(intents);
    expect(await client(fake.fetchImpl).getStatus()).toMatchObject({ instanceCount: 1, pairings: [] });
  });
});

describe('pairing', () => {
  const p = vectors.pairing;

  /** The companion side of pairing/complete, with the node implementation. */
  function pairingCompanion({ code12 = p.code12, prove = true } = {}) {
    return vi.fn(async (url, init) => {
      const { clientNonce, codeProof, ...rest } = JSON.parse(init.body);
      expect(rest).toEqual({});
      if (!node.verifyPairingCodeProof(code12, clientNonce, codeProof)) {
        return new Response(JSON.stringify({ success: false, error: { code: 'pairing_code_invalid', message: 'x' } }), { status: 400 });
      }
      const sealedToken = node.sealPairingToken(code12, clientNonce, 'p2', EXT_TOKEN);
      const text = JSON.stringify({ success: true, pairingId: 'p2', sealedToken, contractVersion: 3 });
      const headers = prove ? { 'x-snmcp-proof': node.pairingResponseProof(code12, clientNonce, 200, text) } : {};
      return new Response(text, { status: 200, headers });
    });
  }

  it('sends only a proof of the code and opens the sealed token', async () => {
    const fetchImpl = pairingCompanion();
    const result = await client(fetchImpl, null).completePairing({ port: 51000, code: p.code12 });
    expect(result).toEqual({ port: 51000, token: EXT_TOKEN, pairingId: 'p2' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:51000/companion/pairing/complete');
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.body).not.toContain(p.code12);
    expect(Object.keys(JSON.parse(init.body)).sort()).toEqual(['clientNonce', 'codeProof']);
  });

  it('a squatter cannot complete a pairing: no proof, or a proof without the code, is refused', async () => {
    await expect(client(pairingCompanion({ prove: false }), null).completePairing({ port: 51000, code: p.code12 })).rejects.toMatchObject({ code: 'companion_untrusted' });
    const echo = vi.fn(async () => jsonResponse(200, { success: true, pairingId: 'p2', sealedToken: 'x', contractVersion: 3 }));
    await expect(client(echo, null).completePairing({ port: 51000, code: p.code12 })).rejects.toMatchObject({ code: 'companion_untrusted' });
  });

  it('maps pairing error envelopes', async () => {
    await expect(client(pairingCompanion({ code12: 'ZZZZZZZZZZZZ' }), null).completePairing({ port: 51000, code: p.code12 })).rejects.toMatchObject({ code: 'pairing_code_invalid', status: 400 });
    const expired = vi.fn(async () => jsonResponse(410, { success: false, error: { code: 'pairing_code_expired', message: 'x' } }));
    await expect(client(expired, null).completePairing({ port: 47600, code: p.code12 })).rejects.toMatchObject({ code: 'pairing_code_expired', status: 410 });
  });
});
