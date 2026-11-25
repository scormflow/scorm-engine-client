/**
 * React binding for {@link OfflineXapiQueue}: how many statements are waiting
 * to reach the LRS, and a way to push them now.
 */
import { useCallback, useEffect, useState } from 'react';
import type { OfflineXapiQueue, XapiFlushResult } from '@scormflow/sdk';

export interface UseOfflineXapiResult {
  /** Statements queued and not yet acknowledged by the LRS. */
  pending: number;
  /** True while a flush started from this hook is in flight. */
  syncing: boolean;
  /** The last flush started from this hook, once it settles. */
  lastFlush: XapiFlushResult | null;
  /** The error from the last flush, if it failed for a non-offline reason. */
  error: unknown;
  /** Deliver the queue now (e.g. from a "Sync now" button). */
  flush: () => Promise<XapiFlushResult | null>;
}

export function useOfflineXapi(queue: OfflineXapiQueue): UseOfflineXapiResult {
  const [pending, setPending] = useState(() => queue.pending());
  const [syncing, setSyncing] = useState(false);
  const [lastFlush, setLastFlush] = useState<XapiFlushResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setPending(queue.pending());
    return queue.subscribe(() => setPending(queue.pending()));
  }, [queue]);

  const flush = useCallback(async () => {
    setSyncing(true);
    setError(null);
    try {
      const result = await queue.flush();
      setLastFlush(result);
      return result;
    } catch (err) {
      setError(err);
      return null;
    } finally {
      setSyncing(false);
    }
  }, [queue]);

  return { pending, syncing, lastFlush, error, flush };
}
