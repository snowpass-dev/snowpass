import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  approveConnectRequest,
  authorizeCapture,
  buildCookieHeader,
  cancelQueuedAction,
  collectCookies,
  connectTab,
  createCapturer,
  handlePermissionsAdded,
  handleTabUpdate,
  openCaptureTab,
  pageProbe,
  refreshBadge,
  runQueuedAction,
  validateAction,
  validateProbeResult,
} from '../lib/capture.js';
import { PENDING_TTL_MS } from '../lib/constants.js';
import {
  addConnectRequest,
  addLocalIntent,
  getCaptureStatus,
  getConnectRequests,
  getNeedsGrant,
  getPending,
  hasLocalIntent,
  queueAction,
  setPairing,
  setPending,
} from '../lib/storage.js';
import { installChromeStub, jsonResponse } from './chromeStub.js';

const O = 'https://acme.service-now.com';
const O2 = 'https://other.service-now.com';
const CUSTOM = 'https://sn.example.com';
const BOUNCE = `${O}/login.do?sysparm_url=%2Fsnmcp_capture`;
const complete = { status: 'complete' };
let chrome;
let companion;
let capturer;
let intents;
let known;

function probeOk(userName = 'admin') {
  chrome.scripting.executeScript.mockResolvedValue([{ frameId: 0, result: { ok: true, token: 'gck-123', userName } }]);
}

function probeFails(reason) {
  chrome.scripting.executeScript.mockResolvedValue([{ frameId: 0, result: { ok: false, reason } }]);
}

function tab(id, url, extra = {}) {
  chrome.tabs._map.set(id, { id, url, status: 'complete', ...extra });
}

/** Drive a tab through its URL change and its load completing, as Chrome does. */
async function visit(id, url, extra = {}) {
  tab(id, url, { status: 'loading', ...extra });
  await handleTabUpdate(capturer, id, { url, status: 'loading' }, { id, url, ...extra });
  tab(id, url, extra);
  return handleTabUpdate(capturer, id, complete, { id, url, status: 'complete', ...extra });
}

beforeEach(async () => {
  chrome = installChromeStub();
  await setPairing({ port: 47600, token: 'snmcp_ext_secret', pairingId: 'p1' });
  intents = [];
  known = [];
  companion = {
    writeCredential: vi.fn(async ({ instanceUrl }) => ({ instanceUrl, generationId: 'g1' })),
    getCaptureIntents: vi.fn(async () => intents),
    listInstances: vi.fn(async () => known.map((instanceUrl) => ({ instanceUrl, credentialPresent: true }))),
  };
  capturer = createCapturer({ companion, sleep: async () => {}, attempts: 5 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('cookies', () => {
  it('buildCookieHeader joins name=value pairs in order', () => {
    expect(buildCookieHeader([{ name: 'JSESSIONID', value: 'abc' }, { name: 'glide_user_route', value: 'r=1' }])).toBe('JSESSIONID=abc; glide_user_route=r=1');
  });
  it('buildCookieHeader drops nameless entries and returns null when empty', () => {
    expect(buildCookieHeader([{ name: '', value: 'x' }, null, { name: 'a', value: '' }])).toBe('a=');
    expect(buildCookieHeader([])).toBeNull();
    expect(buildCookieHeader(undefined)).toBeNull();
  });
  it('collectCookies adds cookies scoped to /api, dedupes, and puts longer paths first', async () => {
    const root = [
      { name: 'JSESSIONID', value: 's', domain: 'acme.service-now.com', path: '/' },
      { name: 'parent', value: 'p', domain: '.service-now.com', path: '/' },
    ];
    const api = [
      { name: 'subpath', value: 'sp', domain: 'acme.service-now.com', path: '/api' },
      ...root,
    ];
    chrome.cookies.getAll.mockImplementation(async ({ url }) => (url === `${O}/` ? root : api));
    const cookies = await collectCookies(O);
    expect(chrome.cookies.getAll).toHaveBeenCalledWith({ url: `${O}/` });
    expect(chrome.cookies.getAll).toHaveBeenCalledWith({ url: `${O}/api/now/` });
    expect(buildCookieHeader(cookies)).toBe('subpath=sp; JSESSIONID=s; parent=p');
  });
});

describe('validateProbeResult', () => {
  it('passes a good result and normalizes bad ones', () => {
    expect(validateProbeResult({ ok: true, token: 't', userName: 'u' })).toEqual({ ok: true, token: 't', userName: 'u' });
    expect(validateProbeResult({ ok: true, token: '', userName: 'u' })).toMatchObject({ ok: false, reason: 'no_token' });
    expect(validateProbeResult({ ok: true, token: 't' })).toEqual({ ok: true, token: 't', userName: null });
    expect(validateProbeResult(null)).toMatchObject({ ok: false });
  });
});

describe('pageProbe (runs in the page)', () => {
  const currentUserOk = () => jsonResponse(200, { result: { user_name: 'admin' } });
  function page({ origin = O, gck, now, field, fetchImpl }) {
    vi.stubGlobal('location', { origin });
    vi.stubGlobal('window', { g_ck: gck, NOW: now });
    vi.stubGlobal('document', { querySelector: (sel) => (field && sel === '#sysparm_ck' ? { value: field } : null) });
    const impl = fetchImpl || vi.fn(async () => currentUserOk());
    vi.stubGlobal('fetch', impl);
    return impl;
  }
  const htmlResponse = (html, { url = `${O}/navpage.do`, status = 200 } = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => html,
  });

  it('reads g_ck and confirms it with current_user, with a timeout', async () => {
    const fetchImpl = page({ gck: 'gck-1' });
    expect(await pageProbe(O, 5000)).toEqual({ ok: true, token: 'gck-1', userName: 'admin' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/now/ui/user/current_user');
    expect(init.headers['X-UserToken']).toBe('gck-1');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('accepts a session proven by user_sys_id alone', async () => {
    page({ gck: 'g', fetchImpl: async () => jsonResponse(200, { result: { user_sys_id: 'abc' } }) });
    expect(await pageProbe(O)).toEqual({ ok: true, token: 'g', userName: '' });
  });

  it('falls back to NOW.g_ck and #sysparm_ck', async () => {
    page({ now: { g_ck: 'now-1' } });
    expect(await pageProbe(O)).toMatchObject({ ok: true, token: 'now-1' });
    page({ field: 'ck-2' });
    expect(await pageProbe(O)).toMatchObject({ ok: true, token: 'ck-2' });
  });

  it('falls back to fetching /navpage.do when the page has no token', async () => {
    const fetchImpl = vi.fn(async (url) =>
      url === '/navpage.do' ? htmlResponse("<script>var g_ck = 'nav-tok';</script>") : currentUserOk(),
    );
    page({ fetchImpl });
    expect(await pageProbe(O)).toEqual({ ok: true, token: 'nav-tok', userName: 'admin' });
    expect(fetchImpl.mock.calls[0][0]).toBe('/navpage.do');
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
    expect(fetchImpl.mock.calls[1][1].headers['X-UserToken']).toBe('nav-tok');
  });

  it('ignores the navpage.do token when it redirected to a login page or has none', async () => {
    page({ fetchImpl: async () => htmlResponse("var g_ck = 'anon';", { url: `${O}/login.do` }) });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'no_token' });
    page({ fetchImpl: async () => htmlResponse('<html>nothing</html>') });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'no_token' });
    page({ fetchImpl: async () => { throw new TypeError('network'); } });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'no_token' });
  });

  it('reports guest sessions, 401s, network errors and origin mismatch', async () => {
    page({ gck: 'g', fetchImpl: async () => jsonResponse(200, { result: { user_name: 'guest' } }) });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'unauthenticated' });
    page({ gck: 'g', fetchImpl: async () => jsonResponse(401, {}) });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'unauthenticated' });
    page({ gck: 'g', fetchImpl: async () => { throw new DOMException('timed out', 'TimeoutError'); } });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'probe_network' });
    page({ gck: 'g', origin: 'https://other.service-now.com' });
    expect(await pageProbe(O)).toEqual({ ok: false, reason: 'origin_mismatch' });
  });

  it('still works when rebuilt from its source, as chrome.scripting does', async () => {
    // Serialized functions lose module scope: rebuild and run it standalone.
    const rebuilt = new Function(`return (${pageProbe.toString()})`)();
    const fetchImpl = vi.fn(async (url) =>
      url === '/navpage.do' ? htmlResponse('g_ck = "rebuilt";') : currentUserOk(),
    );
    page({ fetchImpl });
    expect(await rebuilt(O, 1000)).toEqual({ ok: true, token: 'rebuilt', userName: 'admin' });
  });
});

describe('captureTab', () => {
  it('happy path: probes, reads cookies, writes, clears pending, closes the auth tab', async () => {
    tab(5, `${O}/snmcp_capture`);
    await setPending(5, O, { auth: 'companion', closeOnSuccess: true });
    probeOk();
    chrome.cookies.getAll.mockResolvedValue([{ name: 'JSESSIONID', value: 's1', path: '/' }, { name: 'BIGipServerpool', value: 'b', path: '/' }]);

    const result = await capturer.captureTab(5, O, { closeOnSuccess: true, pending: true });

    expect(result).toEqual({ ok: true, userName: 'admin' });
    expect(chrome.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId: 5, frameIds: [0] }, world: 'MAIN', func: pageProbe }),
    );
    expect(chrome.scripting.executeScript.mock.calls[0][0].args[0]).toBe(O);
    expect(companion.writeCredential).toHaveBeenCalledWith({
      instanceUrl: O,
      token: 'gck-123',
      cookie: 'JSESSIONID=s1; BIGipServerpool=b',
      userName: 'admin',
    });
    expect(await getPending(5)).toBeNull();
    expect(chrome.tabs.remove).toHaveBeenCalledWith(5);
    expect((await getCaptureStatus())[O]).toMatchObject({ state: 'ok', userName: 'admin' });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '' });
  });

  it('keeps a tab the user was already using open', async () => {
    tab(6, `${O}/now/nav/ui/home`);
    probeOk();
    await capturer.captureTab(6, O, { closeOnSuccess: false });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('does not close a tab that left the instance while capturing', async () => {
    tab(5, `${O}/snmcp_capture`);
    chrome.scripting.executeScript.mockImplementation(async () => {
      tab(5, 'https://www.example.com/');
      return [{ result: { ok: true, token: 't', userName: 'u' } }];
    });
    expect(await capturer.captureTab(5, O, { closeOnSuccess: true })).toMatchObject({ ok: true });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('a failure clears the tab mark, reports in the badge, and the tab is never closed later (review H2/A2)', async () => {
    const url = `${O}/snmcp_capture`;
    tab(5, url);
    await setPending(5, O, { auth: 'companion', closeOnSuccess: true });
    probeFails('no_token');

    const result = await capturer.captureTab(5, O, { closeOnSuccess: true, pending: true });

    expect(result).toEqual({ ok: false, reason: 'no_token' });
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(5);
    expect(companion.writeCredential).not.toHaveBeenCalled();
    expect(await getPending(5)).toBeNull();
    expect((await getCaptureStatus())[O]).toMatchObject({ state: 'failed', reason: 'no_token' });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '!' });

    // The user keeps working in that tab: nothing captures, nothing closes.
    probeOk();
    chrome.scripting.executeScript.mockClear();
    await visit(5, `${O}/navpage.do`);
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('an unauthenticated probe on a pending tab keeps waiting without recording a failure', async () => {
    tab(5, `${O}/some_mfa_step.do`);
    await setPending(5, O, { auth: 'companion', closeOnSuccess: true });
    probeFails('unauthenticated');
    expect(await capturer.captureTab(5, O, { closeOnSuccess: true, pending: true })).toEqual({ ok: false, reason: 'unauthenticated' });
    expect(await getPending(5)).toMatchObject({ origin: O });
    expect(await getCaptureStatus()).toEqual({});
  });

  it('a tab closed mid-capture is not a failure (review M1)', async () => {
    tab(5, `${O}/snmcp_capture`);
    await setPending(5, O, { auth: 'companion', closeOnSuccess: true });
    chrome.scripting.executeScript.mockImplementation(async () => {
      chrome.tabs._map.delete(5);
      throw new Error('No tab with id: 5');
    });
    expect(await capturer.captureTab(5, O, { closeOnSuccess: true, pending: true })).toEqual({ ok: false, reason: 'tab_gone' });
    expect(await getCaptureStatus()).toEqual({});
    expect(chrome.action.setBadgeText).not.toHaveBeenCalledWith({ text: '!' });
    expect(await getPending(5)).toBeNull();
  });

  it('succeeds when the token appears on a later attempt', async () => {
    tab(5, `${O}/snmcp_capture`);
    chrome.scripting.executeScript
      .mockResolvedValueOnce([{ result: { ok: false, reason: 'no_token' } }])
      .mockResolvedValueOnce([{ result: { ok: true, token: 't', userName: 'u' } }]);
    expect(await capturer.captureTab(5, O)).toMatchObject({ ok: true });
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(2);
  });

  it('reports a companion write failure, clears the mark and leaves the tab open', async () => {
    tab(5, `${O}/snmcp_capture`);
    await setPending(5, O, { auth: 'companion', closeOnSuccess: true });
    probeOk();
    companion.writeCredential.mockRejectedValue(Object.assign(new Error('down'), { code: 'unreachable' }));
    expect(await capturer.captureTab(5, O, { closeOnSuccess: true, pending: true })).toEqual({ ok: false, reason: 'unreachable' });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    expect(await getPending(5)).toBeNull();
  });

  it('does nothing when not paired', async () => {
    await chrome.storage.local.remove('pairing');
    tab(5, `${O}/snmcp_capture`);
    expect(await capturer.captureTab(5, O)).toEqual({ ok: false, reason: 'not_paired' });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('bails when the tab moved to another origin, or is incognito', async () => {
    tab(5, 'https://idp.example.com/sso');
    expect(await capturer.captureTab(5, O)).toEqual({ ok: false, reason: 'origin_changed' });
    tab(6, `${O}/navpage.do`, { incognito: true });
    expect(await capturer.captureTab(6, O)).toEqual({ ok: false, reason: 'incognito' });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('dedupes concurrent captures of one tab, but runs each tab on its own (review H2/D)', async () => {
    tab(5, `${O}/snmcp_capture`);
    tab(6, `${O}/snmcp_capture`);
    await setPending(5, O, { auth: 'local', closeOnSuccess: true });
    await setPending(6, O, { auth: 'local', closeOnSuccess: true });
    probeOk();
    const [a, b] = await Promise.all([
      capturer.captureTab(5, O, { closeOnSuccess: true, pending: true }),
      capturer.captureTab(5, O, { closeOnSuccess: true, pending: true }),
    ]);
    expect(a).toBe(b);
    const c = await capturer.captureTab(6, O, { closeOnSuccess: true, pending: true });
    expect(c).toMatchObject({ ok: true });
    expect(companion.writeCredential).toHaveBeenCalledTimes(2);
    expect(chrome.tabs.remove).toHaveBeenCalledWith(5);
    expect(chrome.tabs.remove).toHaveBeenCalledWith(6);
    expect(await getPending(5)).toBeNull();
    expect(await getPending(6)).toBeNull();
  });
});

describe('consent: which tabs may capture (review H1)', () => {
  it('a page forcing the capture URL without any intent captures nothing and closes nothing', async () => {
    // A third-party page did: location.href = "<instance>/login.do?sysparm_url=/snmcp_capture"
    tab(9, `${O2}/navpage.do`);
    probeOk();
    await visit(9, `${O2}/login.do?sysparm_url=/snmcp_capture`);
    await visit(9, `${O2}/snmcp_capture`);
    await visit(9, `${O2}/navpage.do`);

    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(companion.writeCredential).not.toHaveBeenCalled();
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    expect(await getPending(9)).toBeNull();
    expect(await getConnectRequests()).toEqual({ [O2]: expect.objectContaining({ tabId: 9 }) });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '!' });
  });

  it('a companion intent lets the login bounce mark the tab; the post-SSO landing captures and closes it', async () => {
    intents = [{ instanceUrl: O, expiresAt: new Date(Date.now() + 60000).toISOString() }];
    await visit(9, BOUNCE);
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(await getPending(9)).toMatchObject({ origin: O, auth: 'companion', closeOnSuccess: true });

    // IdP on another origin, then an SSO hop on the instance: ignored.
    await handleTabUpdate(capturer, 9, complete, { id: 9, url: 'https://idp.example.com/app/sso/saml' });
    await handleTabUpdate(capturer, 9, complete, { id: 9, url: `${O}/saml_redirector.do?x=1` });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();

    probeOk();
    const result = await visit(9, `${O}/now/nav/ui/home`);
    expect(result).toMatchObject({ ok: true });
    expect(chrome.tabs.remove).toHaveBeenCalledWith(9);
  });

  it('intents for other origins, and expired intents, do not count', async () => {
    intents = [
      { instanceUrl: O2, expiresAt: new Date(Date.now() + 60000).toISOString() },
      { instanceUrl: O, expiresAt: new Date(Date.now() - 1000).toISOString() },
    ];
    expect(await authorizeCapture(companion, O)).toBeNull();
    expect(await authorizeCapture(companion, O2)).toEqual({ auth: 'companion', closeOnSuccess: true });
  });

  it('matches intents and known instances by origin, and treats a bad expiry as expired', async () => {
    intents = [{ instanceUrl: `${O}/`, expiresAt: new Date(Date.now() + 60000).toISOString() }];
    expect(await authorizeCapture(companion, O)).toEqual({ auth: 'companion', closeOnSuccess: true });
    intents = [{ instanceUrl: O, expiresAt: 'soon' }];
    expect(await authorizeCapture(companion, O)).toBeNull();
    intents = [];
    known = ['https://ACME.service-now.com/'];
    expect(await authorizeCapture(companion, O)).toEqual({ auth: 'known', closeOnSuccess: false });
  });

  it('keeps the mark openCaptureTab wrote while the first tab event was being decided', async () => {
    known = [O];
    let releaseIntents;
    companion.getCaptureIntents.mockImplementation(
      () => new Promise((resolve) => { releaseIntents = () => resolve([]); }),
    );
    // The new tab's first event starts deciding before openCaptureTab marks it...
    tab(100, BOUNCE, { status: 'loading' });
    const deciding = handleTabUpdate(capturer, 100, { url: BOUNCE }, { id: 100, url: BOUNCE });
    await vi.waitFor(() => expect(releaseIntents).toBeTypeOf('function'));
    await setPending(100, O, { auth: 'local', closeOnSuccess: true });
    // ...and the local intent is consumed (another tab's capture succeeded).
    releaseIntents();
    await deciding;
    expect(await getPending(100)).toMatchObject({ auth: 'local', closeOnSuccess: true });
  });

  it('treats an unreachable companion or a client without intents as no intent', async () => {
    companion.getCaptureIntents.mockRejectedValue(Object.assign(new Error('x'), { code: 'unreachable' }));
    companion.listInstances.mockRejectedValue(Object.assign(new Error('x'), { code: 'unreachable' }));
    expect(await authorizeCapture(companion, O)).toBeNull();
    expect(await authorizeCapture({ listInstances: async () => [] }, O)).toBeNull();
  });

  it('a local intent from the popup counts', async () => {
    await addLocalIntent(O);
    expect(await authorizeCapture(companion, O)).toEqual({ auth: 'local', closeOnSuccess: true });
  });

  it('a known instance at the capture path refreshes, but its tab is not closed', async () => {
    known = [O];
    tab(9, `${O}/snmcp_capture`);
    probeOk();
    const result = await visit(9, `${O}/snmcp_capture`);
    expect(result).toMatchObject({ ok: true });
    expect(companion.writeCredential).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('a known instance does not capture from ordinary pages', async () => {
    known = [O];
    probeOk();
    expect(await visit(9, `${O}/incident_list.do`)).toBeNull();
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('duplicate tabs marked while the intent existed both capture after it was consumed', async () => {
    intents = [{ instanceUrl: O, expiresAt: new Date(Date.now() + 60000).toISOString() }];
    await visit(1, BOUNCE);
    await visit(2, BOUNCE);
    intents = []; // the first successful write consumes the companion intent
    probeOk();
    expect(await visit(1, `${O}/snmcp_capture`)).toMatchObject({ ok: true });
    expect(await visit(2, `${O}/snmcp_capture`)).toMatchObject({ ok: true });
    expect(chrome.tabs.remove).toHaveBeenCalledWith(1);
    expect(chrome.tabs.remove).toHaveBeenCalledWith(2);
  });

  it('handles the url and complete events of one tab in order', async () => {
    intents = [{ instanceUrl: O, expiresAt: new Date(Date.now() + 60000).toISOString() }];
    const url = `${O}/snmcp_capture`;
    tab(4, url);
    probeOk();
    // Signed in already: the redirect lands at once, both events arrive together.
    const [first, second] = await Promise.all([
      handleTabUpdate(capturer, 4, { url, status: 'loading' }, { id: 4, url }),
      handleTabUpdate(capturer, 4, complete, { id: 4, url, status: 'complete' }),
    ]);
    expect(first).toBeNull();
    expect(second).toMatchObject({ ok: true });
  });

  it('ignores events that are neither a URL change nor a finished load', async () => {
    expect(await handleTabUpdate(capturer, 4, { title: 'x' }, { id: 4, url: BOUNCE })).toBeNull();
    expect(await handleTabUpdate(capturer, 4, { status: 'loading' }, { id: 4, url: BOUNCE })).toBeNull();
    expect(companion.getCaptureIntents).not.toHaveBeenCalled();
    expect(chrome.storage.session.get).not.toHaveBeenCalled();
  });

  it('ignores incognito tabs entirely', async () => {
    intents = [{ instanceUrl: O, expiresAt: new Date(Date.now() + 60000).toISOString() }];
    probeOk();
    expect(await visit(4, `${O}/snmcp_capture`, { incognito: true })).toBeNull();
    expect(companion.getCaptureIntents).not.toHaveBeenCalled();
    expect(await getConnectRequests()).toEqual({});
  });

  it('ignores an expired pending marker', async () => {
    await setPending(4, O, { auth: 'local', closeOnSuccess: true }, Date.now() - PENDING_TTL_MS - 1);
    expect(await visit(4, `${O}/now/nav/ui/home`)).toBeNull();
  });

  it('a long-lived pending tab still captures but is no longer closed (re-review L7)', async () => {
    const created = Date.now() - PENDING_TTL_MS - 60_000;
    await setPending(4, O, { auth: 'companion', closeOnSuccess: true }, created);
    await chrome.storage.session.set({ 'pending:4': { ...(await chrome.storage.session.get('pending:4'))['pending:4'], setAt: Date.now() - 1000 } });
    probeOk();
    expect(await visit(4, `${O}/now/nav/ui/home`)).toMatchObject({ ok: true });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('any event on a pending tab keeps its mark alive', async () => {
    const old = Date.now() - PENDING_TTL_MS + 1000;
    await setPending(4, O, { auth: 'companion', closeOnSuccess: true }, old);
    await handleTabUpdate(capturer, 4, { url: BOUNCE }, { id: 4, url: BOUNCE });
    const marker = await getPending(4);
    expect(marker.setAt).toBeGreaterThan(old);
    expect(marker).toMatchObject({ auth: 'companion', closeOnSuccess: true });
  });

  it('a custom domain without a grant and without an intent is ignored (no "Allow access" lure)', async () => {
    const url = `${CUSTOM}/login.do?sysparm_url=/snmcp_capture`;
    await handleTabUpdate(capturer, 2, { url }, { id: 2, url });
    expect(await getNeedsGrant()).toEqual([]);
    expect(await getConnectRequests()).toEqual({});
    expect(await getPending(2)).toBeNull();
  });

  it('a custom domain with an intent asks for access, then captures once granted', async () => {
    intents = [{ instanceUrl: CUSTOM, expiresAt: new Date(Date.now() + 60000).toISOString() }];
    const bounce = `${CUSTOM}/login.do?sysparm_url=/snmcp_capture`;
    await handleTabUpdate(capturer, 2, { url: bounce }, { id: 2, url: bounce });
    expect(await getNeedsGrant()).toEqual([CUSTOM]);
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '!' });
    expect(await getPending(2)).toMatchObject({ origin: CUSTOM });

    const landing = `${CUSTOM}/navpage.do`;
    await handleTabUpdate(capturer, 2, complete, { id: 2, url: landing });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();

    chrome.permissions._grants.add('https://sn.example.com/*');
    tab(2, landing);
    probeOk();
    const results = await handlePermissionsAdded(capturer);
    expect(await getNeedsGrant()).toEqual([]);
    expect(results).toEqual([{ ok: true, userName: 'admin' }]);
  });
});

describe('popup-driven actions', () => {
  it('openCaptureTab records a local intent before opening the login bounce, and marks it', async () => {
    let intentAtCreate = null;
    chrome.tabs.create.mockImplementation(async ({ url, active }) => {
      intentAtCreate = await hasLocalIntent(O);
      const created = { id: 100, url, active, status: 'loading' };
      chrome.tabs._map.set(100, created);
      return created;
    });
    const { ok, tabId } = await openCaptureTab(O, { active: false });
    expect(ok).toBe(true);
    expect(intentAtCreate).toBe(true);
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: BOUNCE, active: false });
    expect(await getPending(tabId)).toMatchObject({ origin: O, auth: 'local', closeOnSuccess: true });
    expect(await openCaptureTab('http://evil.example')).toEqual({ ok: false, reason: 'bad_instance' });
  });

  it('a successful capture consumes the local intent', async () => {
    const { tabId } = await openCaptureTab(O);
    probeOk();
    expect(await visit(tabId, `${O}/snmcp_capture`)).toMatchObject({ ok: true });
    expect(await hasLocalIntent(O)).toBe(false);
  });

  it('connectTab captures the active tab without closing it', async () => {
    tab(8, `${O}/incident.do?sys_id=1`);
    probeOk();
    expect(await connectTab(capturer, 8)).toMatchObject({ ok: true });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('connectTab refuses SSO pages, non-instances, ungranted origins and incognito tabs', async () => {
    tab(1, `${O}/login.do`);
    tab(2, 'chrome://newtab/');
    tab(3, `${CUSTOM}/navpage.do`);
    tab(4, `${O}/navpage.do`, { incognito: true });
    expect(await connectTab(capturer, 1)).toEqual({ ok: false, reason: 'sso_page' });
    expect(await connectTab(capturer, 2)).toEqual({ ok: false, reason: 'not_instance' });
    expect(await connectTab(capturer, 3)).toEqual({ ok: false, reason: 'no_access' });
    expect(await connectTab(capturer, 4)).toEqual({ ok: false, reason: 'incognito' });
  });

  it('approving a connect request captures from the tab that asked and closes it if it is a capture page', async () => {
    tab(9, `${O2}/snmcp_capture`);
    await addConnectRequest(O2, 9);
    probeOk();
    expect(await approveConnectRequest(capturer, O2)).toMatchObject({ ok: true });
    expect(companion.writeCredential).toHaveBeenCalledWith(expect.objectContaining({ instanceUrl: O2 }));
    expect(chrome.tabs.remove).toHaveBeenCalledWith(9);
    expect(await getConnectRequests()).toEqual({});
  });

  it('approving a connect request whose tab is gone opens a capture tab', async () => {
    await addConnectRequest(O2, 77);
    const result = await approveConnectRequest(capturer, O2);
    expect(result).toMatchObject({ ok: true, tabId: expect.any(Number) });
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: `${O2}/login.do?sysparm_url=%2Fsnmcp_capture`, active: true });
    expect(await hasLocalIntent(O2)).toBe(true);
  });

  it('refreshBadge lists connect requests', async () => {
    await addConnectRequest(O2, 9);
    await refreshBadge();
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: '!' });
    expect(chrome.action.setTitle.mock.calls.at(-1)[0].title).toContain(O2);
  });
});

describe('queued popup actions (review M3)', () => {
  it('validates actions', () => {
    expect(validateAction({ kind: 'openCapture', origin: O, active: true })).toEqual({ kind: 'openCapture', origin: O, active: true });
    expect(validateAction({ kind: 'connectTab', origin: O, tabId: 3 })).toEqual({ kind: 'connectTab', origin: O, tabId: 3 });
    expect(validateAction({ kind: 'connectTab', origin: O })).toBeNull();
    expect(validateAction({ kind: 'openCapture', origin: 'http://evil.example' })).toBeNull();
    expect(validateAction({ kind: 'exec', origin: O })).toBeNull();
  });

  it('runs a queued action once when the popup follows up', async () => {
    await queueAction('action-1', { kind: 'openCapture', origin: O, active: false });
    const first = await runQueuedAction(capturer, 'action-1');
    expect(first).toMatchObject({ ok: true });
    // A repeat joins the finished run instead of opening a second tab.
    expect(await runQueuedAction(capturer, 'action-1')).toEqual(first);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(await runQueuedAction(capturer, 'never-queued')).toEqual({ ok: false, reason: 'action_expired' });
  });

  it('runs the action from permissions.onAdded when the popup closed during the prompt', async () => {
    await queueAction('action-2', { kind: 'openCapture', origin: CUSTOM, active: true });
    await handlePermissionsAdded(capturer); // not granted yet: stays queued
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    chrome.permissions._grants.add('https://sn.example.com/*');
    await handlePermissionsAdded(capturer);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    // A popup that survived and follows up joins the same run: still one tab.
    expect(await runQueuedAction(capturer, 'action-2')).toMatchObject({ ok: true });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
  });

  it('a refused prompt cancels the action', async () => {
    await queueAction('action-3', { kind: 'openCapture', origin: CUSTOM, active: true });
    await cancelQueuedAction('action-3');
    chrome.permissions._grants.add('https://sn.example.com/*');
    await handlePermissionsAdded(capturer);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it('connectTab actions check the tab still shows the origin the user saw', async () => {
    tab(8, `${O2}/navpage.do`);
    await queueAction('action-4', { kind: 'connectTab', origin: O, tabId: 8 });
    expect(await runQueuedAction(capturer, 'action-4')).toEqual({ ok: false, reason: 'origin_changed' });
  });
});
