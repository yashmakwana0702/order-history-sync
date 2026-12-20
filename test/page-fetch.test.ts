import { afterEach, describe, expect, it, vi } from 'vitest';
import { classify } from '../src/lib/classify';
import { pageFetchInPage } from '../src/lib/page-fetch';

describe('pageFetchInPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns { status: -1, body: "" } instead of throwing on a network/CORS failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const result = await pageFetchInPage({ url: 'https://example.test/x' });
    expect(result).toEqual({ status: -1, body: '' });
  });
});

describe('classify with a network failure result', () => {
  it('classifies status -1 as unreachable, never unauthorized', () => {
    const result = classify({ status: -1, body: '' }, () => false);
    expect(result.class).toBe('unreachable');
  });
});
