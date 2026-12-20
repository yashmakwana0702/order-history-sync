import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformCallError } from '../src/lib/errors';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('execPageFetch', () => {
  it('throws a tab_lost PlatformCallError when executeScript returns no result', async () => {
    vi.stubGlobal('chrome', {
      scripting: {
        executeScript: vi.fn().mockResolvedValue([{}]),
      },
    });
    const { execPageFetch } = await import('../src/sw/tabs');
    await expect(execPageFetch(1, { url: 'https://example.test' })).rejects.toThrow(PlatformCallError);
    await expect(execPageFetch(1, { url: 'https://example.test' })).rejects.toMatchObject({
      failureClass: 'tab_lost',
    });
  });

  it('returns the page-fetch result when executeScript succeeds', async () => {
    vi.stubGlobal('chrome', {
      scripting: {
        executeScript: vi.fn().mockResolvedValue([{ result: { status: 200, body: '{}' } }]),
      },
    });
    const { execPageFetch } = await import('../src/sw/tabs');
    const result = await execPageFetch(1, { url: 'https://example.test' });
    expect(result).toEqual({ status: 200, body: '{}' });
  });
});

describe('execReadCookie', () => {
  it('throws a tab_lost PlatformCallError when executeScript returns no result', async () => {
    vi.stubGlobal('chrome', {
      scripting: {
        executeScript: vi.fn().mockResolvedValue([]),
      },
    });
    const { execReadCookie } = await import('../src/sw/tabs');
    await expect(execReadCookie(1, 'csrf')).rejects.toThrow(PlatformCallError);
  });

  it('returns null, not an error, for a cookie that is legitimately absent', async () => {
    vi.stubGlobal('chrome', {
      scripting: {
        executeScript: vi.fn().mockResolvedValue([{ result: null }]),
      },
    });
    const { execReadCookie } = await import('../src/sw/tabs');
    await expect(execReadCookie(1, 'csrf')).resolves.toBeNull();
  });
});
