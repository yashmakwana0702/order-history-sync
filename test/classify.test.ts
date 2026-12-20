import { describe, expect, it } from 'vitest';
import { classify } from '../src/lib/classify';

const isRefusal = (json: unknown) => {
  const j = json as { statusCode?: number };
  return j.statusCode !== 0;
};

describe('classify', () => {
  it('classifies a normal JSON success as ok', () => {
    const result = classify({ status: 200, body: JSON.stringify({ statusCode: 0 }) }, isRefusal);
    expect(result.class).toBe('ok');
  });

  it('classifies a refusal JSON body as unauthorized', () => {
    const result = classify({ status: 200, body: JSON.stringify({ statusCode: 1 }) }, isRefusal);
    expect(result.class).toBe('unauthorized');
  });

  it('classifies a 401 JSON body as unauthorized', () => {
    const result = classify({ status: 401, body: JSON.stringify({ error: 'nope' }) }, isRefusal);
    expect(result.class).toBe('unauthorized');
  });

  it('classifies a 403 that is not JSON as unreachable, never unauthorized', () => {
    const result = classify({ status: 403, body: '<html>Access Denied</html>' }, isRefusal);
    expect(result.class).toBe('unreachable');
  });

  it('classifies a Cloudflare HTML challenge page as unreachable', () => {
    const result = classify({ status: 200, body: '<html><body>Checking your browser…</body></html>' }, isRefusal);
    expect(result.class).toBe('unreachable');
  });

  it('classifies a 5xx as unreachable', () => {
    const result = classify({ status: 503, body: 'Service Unavailable' }, isRefusal);
    expect(result.class).toBe('unreachable');
  });

  it('classifies a 429 as unreachable', () => {
    const result = classify({ status: 429, body: 'Too Many Requests' }, isRefusal);
    expect(result.class).toBe('unreachable');
  });
});
