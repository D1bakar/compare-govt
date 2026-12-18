import { describe, expect, test } from 'bun:test';

import { runPerKey, runPool } from '../src/server/pool';

describe('runPool', () => {
  test('caps concurrency and preserves order', async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 50 }, (_, i) => i);
    const results = await runPool(items, 5, async (item) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return item * 2;
    });
    expect(peak).toBeLessThanOrEqual(5);
    expect(results).toEqual(items.map((i) => i * 2));
  });

  test('handles empty input and limit larger than input', async () => {
    expect(await runPool([], 4, async () => 1)).toEqual([]);
    expect(await runPool([1, 2], 99, async (n) => n + 1)).toEqual([2, 3]);
  });
});

describe('runPerKey', () => {
  test('serializes items that share a key, parallelizes across keys', async () => {
    const items = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1'];
    const activeByKey = new Map<string, number>();
    const peakByKey = new Map<string, number>();
    const order: string[] = [];

    const results = await runPerKey(
      items,
      (item) => item[0],
      2,
      async (item) => {
        const key = item[0];
        const active = (activeByKey.get(key) ?? 0) + 1;
        activeByKey.set(key, active);
        peakByKey.set(key, Math.max(peakByKey.get(key) ?? 0, active));
        order.push(item);
        await new Promise((resolve) => setTimeout(resolve, 3));
        activeByKey.set(key, active - 1);
        return item.toUpperCase();
      },
    );

    // Never two in flight for the same key…
    for (const peak of peakByKey.values()) expect(peak).toBe(1);
    // Returned results follow input order; execution order is only
    // guaranteed per key (groups run in parallel and may interleave).
    expect(results).toEqual(items.map((i) => i.toUpperCase()));
    for (const key of ['a', 'b', 'c']) {
      expect(order.filter((item) => item[0] === key)).toEqual(items.filter((item) => item[0] === key));
    }
  });

  test('respects the global concurrency cap across groups', async () => {
    const items = Array.from({ length: 20 }, (_, i) => `k${i % 10}-${i}`);
    let active = 0;
    let peak = 0;
    await runPerKey(
      items,
      (item) => item.split('-')[0],
      3,
      async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active--;
      },
    );
    expect(peak).toBeLessThanOrEqual(3);
  });
});
