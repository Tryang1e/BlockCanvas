/**
 * Back-off for map requests the server refused (429/503) or that failed: doubling from 1 s up to 30 s,
 * spread ±25% so tabs refused together do not come back together, and never sooner than the server's
 * Retry-After (delta seconds, capped at 5 minutes). Shared by the renderer, its workers and the page.
 */
export const RETRY_BASE_MS = 1000, RETRY_MAX_MS = 30_000;

/** Delay before the next try after `failures` failed tries in a row (1 = the first failure). */
export function retryDelay(failures: number, retryAfter?: string | null, random: () => number = Math.random): number {
  const base = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1)) * (0.75 + random() * 0.5);
  const after = retryAfter ? Number(retryAfter) : NaN;
  return Math.max(base, Number.isFinite(after) && after > 0 ? Math.min(after, 300) * 1000 : 0);
}

/** Worth trying again later: refused for now (429/503), a server error, or no answer at all (null). */
export const retryable = (status: number | null) => status === null || status === 429 || status >= 500;

/**
 * fetch() that tries again with retryDelay while `retryable` allows, up to `attempts` tries, for one-off
 * start-up requests (assets, world list) that would otherwise leave the page broken until a reload.
 * Resolves with the last response (check `ok`); rejects when aborted or when the last try got no answer.
 */
export async function fetchWithRetry(url: string, init: RequestInit = {}, attempts = 5): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let response: Response | null = null;
    try { response = await fetch(url, init); }
    catch (error) { if (init.signal?.aborted || attempt >= attempts) throw error; }
    if (response && (response.ok || !retryable(response.status) || attempt >= attempts)) return response;
    const delay = retryDelay(attempt, response?.headers.get("retry-after"));
    await new Promise<void>((resolve, reject) => {
      const signal = init.signal;
      const stop = () => { clearTimeout(timer); reject(signal?.reason ?? new Error("Aborted")); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, delay);
      if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
    });
  }
}
