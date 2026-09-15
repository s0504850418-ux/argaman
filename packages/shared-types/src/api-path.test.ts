import { describe, expect, it } from 'vitest';

import { API_BASE_PATH, isApiBaseUrl, routePathFromFunctionPath } from './api-path.ts';

/**
 * QA finding B1, both halves: the base URL a client is given, and the route
 * the Edge Function reads back out of what Supabase delivers.
 */

describe('the API base URL', () => {
  it('is the API function, on hosted Supabase and locally', () => {
    expect(API_BASE_PATH).toBe('/functions/v1/api');
    expect(isApiBaseUrl('https://rxupwboaoqxcndmhusiy.supabase.co/functions/v1/api')).toBe(true);
    expect(isApiBaseUrl('http://127.0.0.1:54321/functions/v1/api')).toBe(true);
    expect(isApiBaseUrl('https://example.supabase.co/functions/v1/api/')).toBe(true);
  });

  it('refuses the documented value that was one segment short', () => {
    expect(isApiBaseUrl('https://rxupwboaoqxcndmhusiy.supabase.co/functions/v1')).toBe(false);
    expect(isApiBaseUrl('http://127.0.0.1:54321/functions/v1')).toBe(false);
  });

  it('refuses a project URL, a different function, a query, and something that is not a URL', () => {
    expect(isApiBaseUrl('https://example.supabase.co')).toBe(false);
    expect(isApiBaseUrl('https://example.supabase.co/functions/v1/apis')).toBe(false);
    expect(isApiBaseUrl('https://example.supabase.co/functions/v1/api?x=1')).toBe(false);
    expect(isApiBaseUrl('/functions/v1/api')).toBe(false);
  });
});

describe('the route inside the function', () => {
  it('drops the function name Supabase keeps in the pathname', () => {
    expect(routePathFromFunctionPath('/api/me')).toBe('/me');
    expect(routePathFromFunctionPath('/api/ready')).toBe('/ready');
    expect(routePathFromFunctionPath('/api/health')).toBe('/health');
    expect(routePathFromFunctionPath('/api/sites/3f7a/plan/change')).toBe(
      '/sites/3f7a/plan/change',
    );
  });

  it('also accepts the version prefix and a forwarded /functions/v1', () => {
    expect(routePathFromFunctionPath('/api/v1/me')).toBe('/me');
    expect(routePathFromFunctionPath('/functions/v1/api/me')).toBe('/me');
    expect(routePathFromFunctionPath('/functions/v1/api/v1/tickets')).toBe('/tickets');
  });

  it('leaves a direct route alone, as the test harness sends it', () => {
    expect(routePathFromFunctionPath('/me')).toBe('/me');
    expect(routePathFromFunctionPath('/tickets')).toBe('/tickets');
  });

  it('removes whole segments only', () => {
    expect(routePathFromFunctionPath('/apiary')).toBe('/apiary');
    expect(routePathFromFunctionPath('/api')).toBe('/');
    expect(routePathFromFunctionPath('/api/')).toBe('/');
  });

  it('is what the old normalisation got wrong: /api/me used to stay /api/me', () => {
    const old = (pathname: string) =>
      pathname.replace(/^\/functions\/v1\/api/, '').replace(/^\/api\/v1/, '');
    expect(old('/api/me')).toBe('/api/me');
    expect(routePathFromFunctionPath('/api/me')).toBe('/me');
  });
});
