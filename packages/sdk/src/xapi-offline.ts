import { ScormHttpError } from './errors.js';
import type { StorageLike } from './transports/local-storage.js';
import { isOfflineError } from './transports/offline.js';
import type { XapiClient, XapiStatement } from './xapi.js';

export interface OfflineXapiQueueOptions {
  /** The LRS client statements are delivered through. */
  xapi: Pick<XapiClient, 'storeStatements'>;
  /**
   * Durable storage for the queue. Defaults to `window.localStorage`, falling
   * back to in-memory storage (not durable).
   */
  storage?: StorageLike;
  /** Storage key for the queue. Default `scormflow:xapi-queue`. */
  key?: string;
  /** Most statements sent per request. Default 50. */
  maxBatchSize?: number;
  /**
   * Called with statements the LRS refused outright: a 400 (invalid statement)
   * or a 409 (a different statement is already stored under the same id).
   * They are dropped from the queue afterwards. Any other error (e.g. a 401)
   * is thrown from the flush and the statements stay queued.
   */
  onRejected?: (statements: XapiStatement[], error: ScormHttpError) => void;
  /**
   * Decide whether an error means "offline, keep the statements queued".
   * Defaults to network errors, timeouts and retryable HTTP statuses (408/429/5xx).
   */
  isOfflineError?: (err: unknown) => boolean;
  /**
   * Flush when the browser fires `online`. Default true when a global
   * `addEventListener` exists. Call {@link OfflineXapiQueue.dispose} to detach.
   */
  flushOnOnline?: boolean;
  /** Inject a clock for deterministic tests. */
  now?: () => Date;
  /** Inject an id generator for deterministic tests. Default `crypto.randomUUID`. */
  uuid?: () => string;
}

/** Outcome of one {@link OfflineXapiQueue.flush}. */
export interface XapiFlushResult {
  /** Ids the LRS acknowledged in this flush (freshly stored or already present). */
  stored: string[];
  /** Statements the LRS refused; reported to `onRejected` and dropped. */
  rejected: XapiStatement[];
  /** Statements still queued (the LRS was unreachable mid-flush). */
  pending: number;
  /** True when the LRS could not be reached. */
  offline: boolean;
}

const DEFAULT_KEY = 'scormflow:xapi-queue';

/**
 * Durable outbox for xAPI statements.
 *
 * Each statement is given an `id` and `timestamp` (unless it already has them)
 * and written to storage before it is sent with `POST /xapi/statements`. When
 * the LRS is unreachable the statements stay queued and {@link enqueue} still
 * resolves, so the content keeps running; the queue is flushed on the next
 * enqueue, on `online`, or via {@link flush}.
 *
 * Resending is safe: the LRS treats an identical statement under an id it
 * already holds as a no-op, so a flush whose response was lost is simply
 * resent. A batch the LRS refuses is retried one statement at a time, so a
 * single bad statement is dropped without holding up the rest.
 *
 * Attachments are not queued: statements may only reference them by `fileUrl`.
 */
export class OfflineXapiQueue {
  private readonly xapi: Pick<XapiClient, 'storeStatements'>;
  private readonly storage: StorageLike;
  private readonly key: string;
  private readonly maxBatchSize: number;
  private readonly onRejected: OfflineXapiQueueOptions['onRejected'];
  private readonly isOffline: (err: unknown) => boolean;
  private readonly now: () => Date;
  private readonly uuid: () => string;
  private readonly listeners = new Set<() => void>();
  private inflight: Promise<XapiFlushResult> | undefined;
  private detachOnline: (() => void) | undefined;

  constructor(opts: OfflineXapiQueueOptions) {
    this.xapi = opts.xapi;
    this.storage = opts.storage ?? defaultStorage();
    this.key = opts.key ?? DEFAULT_KEY;
    this.maxBatchSize = Math.max(1, opts.maxBatchSize ?? 50);
    this.onRejected = opts.onRejected;
    this.isOffline = opts.isOfflineError ?? isOfflineError;
    this.now = opts.now ?? (() => new Date());
    this.uuid = opts.uuid ?? (() => globalThis.crypto.randomUUID());

    const target = globalThis as {
      addEventListener?: (type: string, fn: () => void) => void;
      removeEventListener?: (type: string, fn: () => void) => void;
    };
    if ((opts.flushOnOnline ?? true) && typeof target.addEventListener === 'function') {
      const onOnline = () => void this.flush().catch(() => undefined);
      target.addEventListener('online', onOnline);
      this.detachOnline = () => target.removeEventListener?.('online', onOnline);
    }
  }

  /**
   * Queue one statement or a batch and try to deliver the queue, returning the
   * ids assigned. Resolves even when the LRS is unreachable.
   */
  async enqueue(statements: XapiStatement | XapiStatement[]): Promise<string[]> {
    const list = Array.isArray(statements) ? statements : [statements];
    if (list.some((s) => s.attachments?.some((a) => !a.fileUrl))) {
      throw new TypeError('OfflineXapiQueue cannot queue attachment bodies; reference them by fileUrl');
    }
    const timestamp = this.now().toISOString();
    const queued = list.map((s) => ({ ...s, id: s.id ?? this.uuid(), timestamp: s.timestamp ?? timestamp }));
    this.write([...this.read(), ...queued]);

    // Wait out a flush that started before these were queued, then send them.
    await this.inflight?.catch(() => undefined);
    await this.flush();
    return queued.map((s) => s.id);
  }

  /**
   * Deliver the queue. Concurrent calls share a single in-flight flush so
   * statements are sent in the order they were queued.
   */
  flush(): Promise<XapiFlushResult> {
    if (this.inflight) return this.inflight;
    const run = this.runFlush().finally(() => {
      this.inflight = undefined;
    });
    this.inflight = run;
    return run;
  }

  /** Number of statements waiting to be delivered. */
  pending(): number {
    return this.read().length;
  }

  /** The statements waiting to be delivered, oldest first. */
  statements(): XapiStatement[] {
    return this.read();
  }

  /** Forget every queued statement (they are lost). */
  clear(): void {
    this.storage.removeItem(this.key);
    this.notify();
  }

  /**
   * Be told whenever the queue changes (statements queued, flush settled,
   * cleared). Returns an unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Detach the `online` listener. */
  dispose(): void {
    this.detachOnline?.();
    this.detachOnline = undefined;
  }

  private async runFlush(): Promise<XapiFlushResult> {
    const result: XapiFlushResult = { stored: [], rejected: [], pending: 0, offline: false };

    for (;;) {
      const batch = this.read().slice(0, this.maxBatchSize);
      if (batch.length === 0) break;
      try {
        result.stored.push(...(await this.xapi.storeStatements(batch)));
        this.remove(batch);
        continue;
      } catch (err) {
        if (this.isOffline(err)) {
          result.offline = true;
          break;
        }
        if (!isRejection(err)) throw err;
        if (batch.length === 1) {
          this.reject(batch, err, result);
          continue;
        }
      }

      // The LRS refused the batch as a whole; find the statements it objects to.
      for (const statement of batch) {
        try {
          result.stored.push(...(await this.xapi.storeStatements(statement)));
          this.remove([statement]);
        } catch (err) {
          if (this.isOffline(err)) {
            result.offline = true;
            break;
          }
          if (!isRejection(err)) throw err;
          this.reject([statement], err, result);
        }
      }
      if (result.offline) break;
    }

    result.pending = this.pending();
    return result;
  }

  private reject(statements: XapiStatement[], err: ScormHttpError, result: XapiFlushResult): void {
    this.remove(statements);
    result.rejected.push(...statements);
    this.onRejected?.(statements, err);
  }

  private remove(statements: XapiStatement[]): void {
    const ids = new Set(statements.map((s) => s.id));
    // Re-read: statements may have been queued while the request was in flight.
    this.write(this.read().filter((s) => !ids.has(s.id)));
  }

  private read(): XapiStatement[] {
    const raw = this.storage.getItem(this.key);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as XapiStatement[];
    } catch {
      return [];
    }
  }

  private write(statements: XapiStatement[]): void {
    if (statements.length === 0) this.storage.removeItem(this.key);
    else this.storage.setItem(this.key, JSON.stringify(statements));
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** The LRS answered and will never accept the statement as sent. */
function isRejection(err: unknown): err is ScormHttpError {
  return err instanceof ScormHttpError && (err.status === 400 || err.status === 409);
}

function defaultStorage(): StorageLike {
  const local = (globalThis as { localStorage?: StorageLike }).localStorage;
  if (local) return local;
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}
