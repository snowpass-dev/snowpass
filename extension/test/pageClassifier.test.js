import { describe, expect, it } from 'vitest';
import {
  captureUrl,
  classifyPage,
  instanceOrigin,
  isSsoHopPage,
  parseInstanceInput,
} from '../lib/pageClassifier.js';

const O = 'https://acme.service-now.com';

describe('classifyPage', () => {
  it('recognizes the capture page and its variants', () => {
    expect(classifyPage(`${O}/snmcp_capture`)).toEqual({ kind: 'capture', origin: O });
    expect(classifyPage(`${O}/snmcp_capture.do`)).toEqual({ kind: 'capture', origin: O });
    expect(classifyPage(`${O}/snmcp_capture?x=1`)).toEqual({ kind: 'capture', origin: O });
    expect(classifyPage(`${O}/nav_to.do?uri=snmcp_capture.do`)).toEqual({ kind: 'capture', origin: O });
    expect(classifyPage(`${O}/nav_to.do?uri=%2Fsnmcp_capture`)).toEqual({ kind: 'capture', origin: O });
  });

  it('recognizes the login bounce, encoded or not', () => {
    const bounce = { kind: 'loginBounce', origin: O };
    expect(classifyPage(`${O}/login.do?sysparm_url=%2Fsnmcp_capture`)).toEqual(bounce);
    expect(classifyPage(`${O}/login.do?sysparm_url=/snmcp_capture`)).toEqual(bounce);
    expect(classifyPage(`${O}/login.do?sysparm_url=%252Fsnmcp_capture`)).toEqual(bounce);
    expect(classifyPage(`${O}/login.do?foo=1&sysparm_url=snmcp_capture.do`)).toEqual(bounce);
    expect(classifyPage(captureUrl(O))).toEqual(bounce);
  });

  it('rejects near misses and other targets', () => {
    expect(classifyPage(`${O}/snmcp_capture_x`)).toBeNull();
    expect(classifyPage(`${O}/x/snmcp_capture`)).toBeNull();
    expect(classifyPage(`${O}/login.do`)).toBeNull();
    expect(classifyPage(`${O}/login.do?sysparm_url=%2Fsnmcp_capture_x`)).toBeNull();
    expect(classifyPage(`${O}/login.do?sysparm_url=https%3A%2F%2Fevil.example%2Fsnmcp_capture`)).toBeNull();
    expect(classifyPage(`${O}/login.do?sysparm_url=%E0%A4%A`)).toBeNull();
    expect(classifyPage(`${O}/nav_to.do?uri=incident.do`)).toBeNull();
    expect(classifyPage(`${O}/now/nav/ui/home`)).toBeNull();
  });

  it('ignores non-instance schemes', () => {
    expect(classifyPage('http://acme.service-now.com/snmcp_capture')).toBeNull();
    expect(classifyPage('chrome://extensions/snmcp_capture')).toBeNull();
    expect(classifyPage('not a url')).toBeNull();
    expect(classifyPage('http://localhost:8080/snmcp_capture')).toEqual({
      kind: 'capture',
      origin: 'http://localhost:8080',
    });
  });
});

describe('isSsoHopPage', () => {
  it('flags SSO, MFA and logout hops', () => {
    for (const path of [
      '/login.do',
      '/login_with_sso.do',
      '/logout.do',
      '/saml_redirector.do',
      '/sso_login.do',
      '/external_logout_complete.do',
      '/auth_redirect.do',
      '/validate_multifactor_auth_code.do',
      '/sp?id=login',
      '/csm?id=csm_login',
      '/sp?id=logout',
    ]) {
      expect(isSsoHopPage(`${O}${path}`), path).toBe(true);
    }
    expect(isSsoHopPage('::bad')).toBe(true);
  });

  it('lets landing pages through', () => {
    for (const path of ['/now/nav/ui/home', '/navpage.do', '/snmcp_capture', '/sp?id=index', '/incident_list.do']) {
      expect(isSsoHopPage(`${O}${path}`), path).toBe(false);
    }
  });
});

describe('instance origins', () => {
  it('accepts https and http://localhost only', () => {
    expect(instanceOrigin('https://ACME.service-now.com/x')).toBe(O);
    expect(instanceOrigin('http://localhost:16001/')).toBe('http://localhost:16001');
    expect(instanceOrigin('http://example.com')).toBeNull();
  });

  it('parses typed instance input', () => {
    expect(parseInstanceInput('acme')).toBe(O);
    expect(parseInstanceInput(' acme.service-now.com/now/nav ')).toBe(O);
    expect(parseInstanceInput('https://sn.example.com/path')).toBe('https://sn.example.com');
    expect(parseInstanceInput('http://sn.example.com')).toBeNull();
    expect(parseInstanceInput('')).toBeNull();
  });

  it('builds the capture URL as the MCP server does', () => {
    expect(captureUrl(O)).toBe(`${O}/login.do?sysparm_url=%2Fsnmcp_capture`);
  });
});
