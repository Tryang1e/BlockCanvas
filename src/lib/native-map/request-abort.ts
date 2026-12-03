/** Cancel only this caller's wait; shared cache reads must remain available to other viewers. */
export function throwIfMapAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw Object.assign(new Error("Map request aborted"), { name: "AbortError" });
}

export function awaitMapTask<T>(task: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return Promise.resolve(task);
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true; signal.removeEventListener("abort", abort); complete();
    };
    const abort = () => finish(() => reject(Object.assign(new Error("Map request aborted"), { name: "AbortError" })));
    // Attach both handlers even for an already-aborted caller: a late shared rejection is observed.
    Promise.resolve(task).then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}
