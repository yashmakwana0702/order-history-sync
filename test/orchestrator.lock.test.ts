import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Adapter } from '../src/lib/types';

vi.mock('../src/lib/db', () => ({
  rawStore: {
    get: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    getAll: vi.fn().mockResolvedValue([]),
    getAllForPlatform: vi.fn().mockResolvedValue([]),
  },
  syncStore: {
    get: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    getAll: vi.fn().mockResolvedValue([]),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const dummyAdapter: Adapter = {
  id: 'zomato',
  category: 'food',
  origin: 'https://example.test',
  tabMatch: 'https://example.test/*',
  parserVersion: 1,
  listPage: vi.fn().mockResolvedValue({ stubs: [], next: null }),
  needsDetail: () => false,
  normalize: () => null,
};

describe('runSync platform lock', () => {
  it('returns busy for a second call on a platform that is already running', async () => {
    // chrome.tabs.query never resolves, so the first run stays "in flight" for this test.
    vi.stubGlobal('chrome', {
      tabs: { query: vi.fn(() => new Promise(() => {})) },
      storage: { local: { set: vi.fn().mockResolvedValue(undefined) } },
    });

    const { runSync } = await import('../src/sw/orchestrator');

    const first = runSync(dummyAdapter, 'quick');
    const second = await runSync(dummyAdapter, 'quick');

    expect(second).toEqual({ status: 'busy', ordersSeen: 0 });
    void first; // intentionally left unresolved; the lock check is purely synchronous
  });

  it('allows a new run once the previous one has finished', async () => {
    vi.stubGlobal('chrome', {
      tabs: {
        query: vi.fn().mockRejectedValue(new Error('no such tab in this test')),
      },
      storage: { local: { set: vi.fn().mockResolvedValue(undefined) } },
    });

    const { runSync } = await import('../src/sw/orchestrator');

    const firstResult = await runSync(dummyAdapter, 'quick');
    expect(firstResult.status).not.toBe('busy');

    const secondResult = await runSync(dummyAdapter, 'quick');
    expect(secondResult.status).not.toBe('busy');
  });
});
