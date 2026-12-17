import { describe, expect, it } from 'vitest';
import { describeError, describeReason } from '../lib/messages.js';

const CODES = [
  // companion / client
  'unreachable', 'timeout', 'starting', 'companion_untrusted', 'unauthorized', 'not_paired',
  'bad_port', 'bad_response', 'contract_mismatch', 'http_error', 'rate_limited', 'internal_error',
  'pairing_code_invalid', 'pairing_code_expired', 'pairing_rate_limited',
  'origin_rejected', 'host_rejected', 'preflight_rejected', 'forbidden_role', 'bad_instance',
  'bad_token', 'instance_url_invalid', 'instance_url_required', 'credentials_invalid',
  'credentials_required', 'not_found', 'write_failed', 'invalid_body', 'invalid_json',
  'payload_too_large',
  // capture
  'no_token', 'unauthenticated', 'no_access', 'script_failed', 'probe_failed', 'probe_network',
  'probe_bad_response', 'origin_changed', 'tab_gone', 'not_instance', 'sso_page', 'incognito',
  'bad_request', 'action_expired',
];

describe('describeError', () => {
  it.each(CODES)('has real text for %s', (code) => {
    const text = describeError(code, { port: 47600 });
    expect(text).not.toMatch(/Request failed/);
    if (code.includes('_')) expect(text).not.toContain(code);
  });

  it('names the port and the way out for pairing problems', () => {
    expect(describeError('unauthorized', { port: 47611 })).toMatch(/Pair again.*port 47611/);
    expect(describeError('companion_untrusted', { port: 47611 })).toMatch(/47611.*not your companion/);
  });

  it('handles HTTP probe codes, credentials_* codes and unknown codes', () => {
    expect(describeReason('probe_http_500')).toBe('the instance answered HTTP 500');
    expect(describeError('credentials_too_long')).toMatch(/did not accept/);
    expect(describeError('brand_new_code')).toBe('Request failed (brand_new_code).');
    expect(describeError(undefined)).toBe('Request failed (unknown error).');
  });
});
