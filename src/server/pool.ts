/**
 * Bounded-concurrency scheduling helpers.
 *
 * The sweep paths previously ran `Promise.all(allSources.map(checkSource))`,
 * which at 1,000+ due sources meant 1,000 simultaneous fetches and one
 * continuous multi-second block on the event loop. These helpers cap global
 * concurrency and serialize work that shares a key (e.g. one host).
 */

/** Run `fn` over items with at most `limit` concurrent invocations. Preserves order. */
export async function runPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => R | Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;
  const width = Math.max(1, Math.min(Math.floor(limit), items.length));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  return results;
}

/**
 * Run `fn` over items grouped by `keyOf`: items sharing a key run strictly
 * one after another (politeness per host), while different groups run through
 * a global pool of `concurrency` slots. Order within a group is preserved.
 */
export async function runPerKey<T, R>(
  items: readonly T[],
  keyOf: (item: T) => string,
  concurrency: number,
  fn: (item: T) => R | Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const groups = new Map<string, { item: T; index: number }[]>();
  items.forEach((item, index) => {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push({ item, index });
    else groups.set(key, [{ item, index }]);
  });

  const groupEntries = [...groups.entries()];
  const groupResults = await runPool(groupEntries, concurrency, async ([, group]) => {
    const out: { index: number; value: R }[] = [];
    for (const entry of group) out.push({ index: entry.index, value: await fn(entry.item) });
    return out;
  });

  const results = new Array<R>(items.length);
  for (const out of groupResults) {
    for (const { index, value } of out) results[index] = value;
  }
  return results;
}
