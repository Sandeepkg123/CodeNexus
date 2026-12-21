/**
 * Run `fn` once the browser is idle (at the latest after `timeout` ms).
 * Returns a function that cancels it. Safari has no requestIdleCallback, so it
 * falls back to a timer.
 */
export function onIdle(fn, timeout = 2000) {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(() => fn(), { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, Math.min(timeout, 1000));
  return () => window.clearTimeout(id);
}

/** False on Data Saver or a 2G connection, where downloading ahead of time costs the user. */
export function canPrefetch() {
  const connection = navigator.connection;
  if (!connection) return true;
  return !connection.saveData && !/(^|-)2g$/.test(connection.effectiveType ?? "");
}
