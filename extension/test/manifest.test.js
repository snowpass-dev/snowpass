import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { installChromeStub } from './chromeStub.js';

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../manifest.json', import.meta.url)), 'utf8'));

describe('manifest', () => {
  it('asks for no more than it uses', () => {
    expect(manifest.permissions.sort()).toEqual(['cookies', 'scripting', 'storage', 'tabs']);
    expect(manifest.permissions).not.toContain('activeTab');
    expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*', 'https://*.service-now.com/*']);
  });

  it('does not run in incognito', () => {
    expect(manifest.incognito).toBe('not_allowed');
  });
});

describe('service worker', () => {
  it('registers its listeners at top level, without an onUpdated filter (Chrome throws on one)', async () => {
    const chrome = installChromeStub();
    chrome.permissions.onAdded = { addListener: vi.fn() };
    vi.resetModules();
    await import('../background.js');
    expect(chrome.tabs.onUpdated.addListener).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.onUpdated.addListener.mock.calls[0]).toHaveLength(1);
    expect(chrome.tabs.onRemoved.addListener).toHaveBeenCalled();
    expect(chrome.tabs.onReplaced.addListener).toHaveBeenCalled();
    expect(chrome.permissions.onAdded.addListener).toHaveBeenCalled();
    expect(chrome.runtime.onMessage.addListener).toHaveBeenCalled();
  });

  it('only answers messages from its own popup', async () => {
    const chrome = installChromeStub();
    vi.resetModules();
    await import('../background.js');
    const [listener] = chrome.runtime.onMessage.listeners;
    const respond = vi.fn();
    const own = `chrome-extension://${chrome.runtime.id}`;
    expect(listener({ type: 'refreshBadge' }, { id: 'someone-else', origin: own }, respond)).toBe(false);
    // A content script of this extension would carry the web page's origin.
    expect(listener({ type: 'refreshBadge' }, { id: chrome.runtime.id, origin: 'https://evil.example', tab: { id: 1 } }, respond)).toBe(false);
    expect(listener({ type: 'refreshBadge' }, { id: chrome.runtime.id }, respond)).toBe(false);
    // The popup page, also when opened in a tab.
    expect(listener({ type: 'queueAction', id: 'x', action: {} }, { id: chrome.runtime.id, origin: own, tab: { id: 2 } }, respond)).toBe(true);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ ok: false, reason: 'bad_request' }));
  });
});
