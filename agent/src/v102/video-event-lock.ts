// One evidence transaction per event directory, even when video capacity > 1.
const tails = new Map<string, Promise<void>>();
export async function withVideoEventLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  tails.set(key, current);
  await previous;
  try { return await work(); }
  finally {
    release();
    if (tails.get(key) === current) tails.delete(key);
  }
}
