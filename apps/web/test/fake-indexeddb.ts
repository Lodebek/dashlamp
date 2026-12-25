/** Just enough of IndexedDB for the notification record: one auto-numbered store per database. */
export function fakeIndexedDB() {
  const dbs = new Map<string, Map<string, Map<number, unknown>>>();
  let next = 0;
  return {
    open(name: string) {
      const req: any = {};
      queueMicrotask(() => {
        const fresh = !dbs.has(name);
        const stores = dbs.get(name) ?? new Map<string, Map<number, unknown>>();
        dbs.set(name, stores);
        req.result = {
          createObjectStore: (s: string) => void stores.set(s, new Map()),
          close: () => undefined,
          transaction: (s: string) => {
            const rows = stores.get(s);
            if (!rows) throw new Error('no such store');
            const tx: any = {};
            const steps: Array<() => void> = [];
            const ask = (get: () => unknown) => {
              const r: any = {};
              steps.push(() => {
                r.result = get();
                r.onsuccess?.();
              });
              return r;
            };
            tx.objectStore = () => ({
              add: (v: unknown) => ask(() => void rows.set(++next, structuredClone(v))),
              delete: (k: number) => ask(() => void rows.delete(k)),
              getAll: () => ask(() => [...rows.values()]),
              getAllKeys: () => ask(() => [...rows.keys()]),
            });
            // Requests run in the order made, including those made while running, then the transaction ends.
            queueMicrotask(() => {
              for (let i = 0; i < steps.length; i++) steps[i]!();
              tx.oncomplete?.();
            });
            return tx;
          },
        };
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
    /** Everything kept, oldest first. */
    rows: (name: string, store: string) => [...(dbs.get(name)?.get(store)?.values() ?? [])] as any[],
  };
}
