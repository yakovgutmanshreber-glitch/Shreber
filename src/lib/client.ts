// Tiny fetch wrapper for client components. Throws with the server's Hebrew
// error message so forms can display it.

// Last successful GET responses, kept in memory for the life of the browser tab.
// Pages seed their state from this ("stale-while-revalidate") so coming back to a
// page shows the previous data instantly instead of a loading screen, while a
// fresh fetch updates it in the background.
const getCache = new Map<string, unknown>();

/** Last data fetched from `path` in this tab, if any. */
export function peek<T>(path: string): T | undefined {
  return getCache.get(path) as T | undefined;
}

export async function api<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(data?.error ?? "שגיאה בבקשה");
  }
  if (!options.method || options.method === "GET") getCache.set(path, data);
  // Any change (POST/PATCH/DELETE) may alter what other pages show: drop every remembered list,
  // so a page opened next never starts from stale data (it simply loads fresh).
  else getCache.clear();
  return data as T;
}
