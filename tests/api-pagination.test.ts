import { describe, expect, test } from 'bun:test';

import { handleApi } from '../src/server';

async function get(path: string): Promise<Response> {
  const url = new URL(path, 'http://127.0.0.1');
  return handleApi(new Request(url), url);
}

describe('GET /api/sources pagination', () => {
  test('without params returns the full list and no total header', async () => {
    const response = await get('/api/sources');
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Total-Count')).toBeNull();
    const body = (await response.json()) as unknown[];
    expect(Array.isArray(body)).toBe(true);
  });

  test('with limit/offset returns a slice plus X-Total-Count', async () => {
    const full = (await (await get('/api/sources')).json()) as unknown[];
    const page = await get('/api/sources?limit=1&offset=0');
    expect(page.status).toBe(200);
    expect(page.headers.get('X-Total-Count')).toBe(String(full.length));
    const body = (await page.json()) as unknown[];
    expect(body.length).toBeLessThanOrEqual(1);

    if (full.length > 1) {
      const second = (await (await get('/api/sources?limit=1&offset=1')).json()) as { id: string }[];
      expect(second[0]?.id).not.toBe((body[0] as { id: string }).id);
    }
  });
});
