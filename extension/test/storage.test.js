import { beforeEach, describe, expect, it } from 'vitest';
import { LOCAL_INTENT_TTL_MS, PENDING_MAX_AGE_MS, PENDING_TTL_MS, QUEUED_ACTION_TTL_MS } from '../lib/constants.js';
import {
  getPairing,
  getPending,
  isPendingFresh,
  mayCloseOnSuccess,
  listPending,
  addLocalIntent,
  consumeLocalIntent,
  hasLocalIntent,
  movePending,
  queueAction,
  setPairing,
  setPending,
  takeQueuedActions,
  touchPending,
} from '../lib/storage.js';
import { installChromeStub } from './chromeStub.js';

const O = 'https://acme.service-now.com';
let chrome;

beforeEach(() => {
  chrome = installChromeStub();
});

describe('pending TTL', () => {
  it('is fresh only within the TTL', () => {
    const now = 1_000_000;
    expect(isPendingFresh({ origin: O, setAt: now }, now)).toBe(true);
    expect(isPendingFresh({ origin: O, setAt: now - PENDING_TTL_MS + 1 }, now)).toBe(true);
    expect(isPendingFresh({ origin: O, setAt: now - PENDING_TTL_MS }, now)).toBe(false);
    expect(isPendingFresh({ origin: O, setAt: now + 10 }, now)).toBe(false);
    expect(isPendingFresh({ origin: O, setAt: 'x' }, now)).toBe(false);
    expect(isPendingFresh(null, now)).toBe(false);
  });

  it('clears an expired marker on read', async () => {
    await setPending(7, O, {}, 1000);
    expect(await getPending(7, 1000 + PENDING_TTL_MS - 1)).toMatchObject({ origin: O });
    expect(await getPending(7, 1000 + PENDING_TTL_MS)).toBeNull();
    expect(chrome.storage.session._data()).not.toHaveProperty('pending:7');
  });

  it('touchPending refreshes a same-origin marker and keeps its auth', async () => {
    await setPending(3, O, { auth: 'companion', closeOnSuccess: true }, 1000);
    expect(await touchPending(3, O, 2000)).toEqual({ origin: O, setAt: 2000, createdAt: 1000, auth: 'companion', closeOnSuccess: true });
    expect(await touchPending(3, 'https://other.service-now.com', 2000)).toBeNull();
    expect((await getPending(3, 2000)).origin).toBe(O);
  });

  it('setPending writes the marker as given (no closeOnSuccess carry-over)', async () => {
    await setPending(3, O, { auth: 'companion', closeOnSuccess: true });
    await setPending(3, O, { auth: 'known', closeOnSuccess: false });
    expect(await getPending(3)).toMatchObject({ auth: 'known', closeOnSuccess: false });
    await setPending(4, O, { auth: 'bogus' });
    expect((await getPending(4)).auth).toBe('local');
  });

  it('a refreshed marker still ends PENDING_MAX_AGE_MS after creation, and stops closing tabs after PENDING_TTL_MS (re-review L7)', async () => {
    const t0 = 1_000_000;
    await setPending(3, O, { auth: 'companion', closeOnSuccess: true }, t0);
    let t = t0;
    while (t + 60_000 < t0 + PENDING_MAX_AGE_MS) {
      t += 60_000;
      expect(await touchPending(3, O, t)).not.toBeNull();
    }
    const marker = await getPending(3, t);
    expect(marker).toMatchObject({ createdAt: t0 });
    expect(mayCloseOnSuccess(marker, t0 + PENDING_TTL_MS - 1)).toBe(true);
    expect(mayCloseOnSuccess(marker, t0 + PENDING_TTL_MS)).toBe(false);
    expect(await touchPending(3, O, t0 + PENDING_MAX_AGE_MS)).toBeNull();
    expect(await getPending(3, t0 + PENDING_MAX_AGE_MS)).toBeNull();
  });

  it('movePending follows a replaced tab', async () => {
    await setPending(3, O, { auth: 'local', closeOnSuccess: true });
    await movePending(3, 30);
    expect(await getPending(3)).toBeNull();
    expect(await getPending(30)).toMatchObject({ origin: O, closeOnSuccess: true });
  });

  it('lists fresh markers and prunes stale ones', async () => {
    const now = Date.now();
    await setPending(1, O, {}, now);
    await setPending(2, O, {}, now - PENDING_TTL_MS - 1);
    expect((await listPending(now)).map((p) => p.tabId)).toEqual([1]);
    expect(chrome.storage.session._data()).not.toHaveProperty('pending:2');
  });
});

describe('pairing storage', () => {
  it('stores only port, token and pairingId in storage.local', async () => {
    await setPairing({ port: 47600, token: 'snmcp_ext_abc', pairingId: 'p1', extra: 'x' });
    expect(chrome.storage.local._data()).toEqual({
      pairing: { port: 47600, token: 'snmcp_ext_abc', pairingId: 'p1' },
    });
    expect(chrome.storage.session._data()).toEqual({});
    expect(await getPairing()).toEqual({ port: 47600, token: 'snmcp_ext_abc', pairingId: 'p1' });
  });

  it('rejects malformed pairings', async () => {
    await expect(setPairing({ port: 0, token: 'snmcp_ext_a', pairingId: 'p' })).rejects.toThrow();
    await expect(setPairing({ port: 47600, token: 'snmcp_mcp_a', pairingId: 'p' })).rejects.toThrow();
    await chrome.storage.local.set({ pairing: { port: 47600, token: 'nope', pairingId: 'p' } });
    expect(await getPairing()).toBeNull();
  });
});

describe('local intents', () => {
  it('expire after the TTL and are consumed on use', async () => {
    await addLocalIntent(O, 1000);
    expect(await hasLocalIntent(O, 1000 + LOCAL_INTENT_TTL_MS - 1)).toBe(true);
    expect(await hasLocalIntent(O, 1000 + LOCAL_INTENT_TTL_MS)).toBe(false);
    expect(await hasLocalIntent('https://other.service-now.com', 1000)).toBe(false);
    await consumeLocalIntent(O, 1000);
    expect(await hasLocalIntent(O, 1000)).toBe(false);
  });
});

describe('queued actions', () => {
  it('are taken exactly once, even concurrently, and expire', async () => {
    const now = 5000;
    await queueAction('a1', { kind: 'openCapture', origin: O }, now);
    await queueAction('a2', { kind: 'openCapture', origin: O }, now - QUEUED_ACTION_TTL_MS);
    const [x, y] = await Promise.all([
      takeQueuedActions(() => true, now),
      takeQueuedActions(() => true, now),
    ]);
    expect([...x, ...y].map((t) => t.id)).toEqual(['a1']);
    expect(chrome.storage.session._data().queuedActions).toEqual({});
  });
});
