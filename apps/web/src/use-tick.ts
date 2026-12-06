// Shared visibility-aware clock ticks: components showing relative times or stopwatches share
// one interval per cadence instead of spawning independent timers that keep ticking when hidden.
import { useEffect, useState } from "react";
import { isPageHidden, onPageVisibility } from "./visibility.ts";

interface Bucket {
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | undefined;
  unwatch: (() => void) | undefined;
}

const buckets = new Map<number, Bucket>();

function startBucket(ms: number, bucket: Bucket): void {
  if (bucket.timer !== undefined || isPageHidden() || !bucket.listeners.size) return;
  bucket.timer = setInterval(() => {
    if (isPageHidden()) {
      stopTimer(bucket);
      return;
    }
    for (const listener of bucket.listeners) listener();
  }, ms);
}

function stopTimer(bucket: Bucket): void {
  if (bucket.timer !== undefined) {
    clearInterval(bucket.timer);
    bucket.timer = undefined;
  }
}

function subscribe(ms: number, listener: () => void): () => void {
  let bucket = buckets.get(ms);
  if (!bucket) {
    bucket = { listeners: new Set(), timer: undefined, unwatch: undefined };
    buckets.set(ms, bucket);
  }
  bucket.listeners.add(listener);
  if (!bucket.unwatch) {
    const b = bucket;
    b.unwatch = onPageVisibility(() => {
      if (isPageHidden()) {
        stopTimer(b);
      } else {
        for (const fn of b.listeners) fn();
        startBucket(ms, b);
      }
    });
  }
  startBucket(ms, bucket);
  return () => {
    bucket.listeners.delete(listener);
    if (!bucket.listeners.size) {
      stopTimer(bucket);
      bucket.unwatch?.();
      bucket.unwatch = undefined;
      buckets.delete(ms);
    }
  };
}

/** Returns `Date.now()`, refreshed every `intervalMs` while `active` and the page is visible. */
export function useTick(intervalMs: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return subscribe(intervalMs, () => setNow(Date.now()));
  }, [intervalMs, active]);
  return now;
}
