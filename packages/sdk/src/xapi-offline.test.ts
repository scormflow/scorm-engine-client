import { describe, expect, it, vi } from 'vitest';

import { ScormHttpError, ScormNetworkError } from './errors.js';
import type { StorageLike } from './transports/local-storage.js';
import type { XapiStatement } from './xapi.js';
import { OfflineXapiQueue } from './xapi-offline.js';

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

/** A fake LRS that stores batches with the same id rules as scorm-engine. */
class FakeLrs {
  online = true;
  stored = new Map<string, string>();
  calls: XapiStatement[][] = [];
  /** Store the batch but "lose" the response, like a dropped connection. */
  dropNextResponse = false;

  async storeStatements(statements: XapiStatement | XapiStatement[]): Promise<string[]> {
    const batch = Array.isArray(statements) ? statements : [statements];
    if (!this.online) throw new ScormNetworkError('offline');
    this.calls.push(batch);
    for (const s of batch) {
      if (typeof s.verb?.id !== 'string') {
        throw new ScormHttpError(400, { code: 'bad_request', message: 'verb.id is required' }, 'Bad Request');
      }
      const prior = this.stored.get(s.id!);
      if (prior !== undefined && prior !== JSON.stringify(s)) {
        throw new ScormHttpError(409, { code: 'statement_conflict', message: 'conflict' }, 'Conflict');
      }
    }
    for (const s of batch) this.stored.set(s.id!, JSON.stringify(s));
    if (this.dropNextResponse) {
      this.dropNextResponse = false;
      throw new ScormNetworkError('connection reset');
    }
    return batch.map((s) => s.id!);
  }
}

function statement(n: number): XapiStatement {
  return {
    actor: { mbox: 'mailto:ada@example.com' },
    verb: { id: 'http://adlnet.gov/expapi/verbs/experienced' },
    object: { id: `https://example.com/activities/${n}` },
  };
}

function setup(opts: { maxBatchSize?: number; onRejected?: (s: XapiStatement[], e: ScormHttpError) => void } = {}) {
  const lrs = new FakeLrs();
  const storage = memoryStorage();
  let n = 0;
  const queue = new OfflineXapiQueue({
    xapi: lrs,
    storage,
    flushOnOnline: false,
    now: () => new Date('2026-11-25T10:00:00.000Z'),
    uuid: () => `id-${++n}`,
    ...opts,
  });
  return { lrs, storage, queue };
}

describe('OfflineXapiQueue', () => {
  it('assigns ids and timestamps and delivers straight away when online', async () => {
    const { lrs, queue } = setup();

    const ids = await queue.enqueue([statement(1), { ...statement(2), id: 'mine', timestamp: '2026-01-01T00:00:00.000Z' }]);

    expect(ids).toEqual(['id-1', 'mine']);
    expect(lrs.calls).toHaveLength(1);
    expect(lrs.calls[0]!.map((s) => s.timestamp)).toEqual(['2026-11-25T10:00:00.000Z', '2026-01-01T00:00:00.000Z']);
    expect(queue.pending()).toBe(0);
  });

  it('keeps statements durably while offline and delivers them in order on flush', async () => {
    const { lrs, storage, queue } = setup();
    lrs.online = false;

    await queue.enqueue(statement(1));
    await queue.enqueue(statement(2));
    expect(queue.pending()).toBe(2);
    expect(JSON.parse(storage.map.get('scormflow:xapi-queue')!)).toHaveLength(2);

    // A fresh queue over the same storage (a page reload) picks the statements up.
    const reloaded = new OfflineXapiQueue({ xapi: lrs, storage, flushOnOnline: false });
    lrs.online = true;
    const result = await reloaded.flush();

    expect(result).toEqual({ stored: ['id-1', 'id-2'], rejected: [], pending: 0, offline: false });
    expect(lrs.calls[0]!.map((s) => s.id)).toEqual(['id-1', 'id-2']);
    expect(storage.map.has('scormflow:xapi-queue')).toBe(false);
  });

  it('resends a batch whose response was lost without the LRS seeing a conflict', async () => {
    const { lrs, queue } = setup();
    lrs.dropNextResponse = true;

    await queue.enqueue(statement(1));
    expect(queue.pending()).toBe(1);

    const result = await queue.flush();
    expect(result.stored).toEqual(['id-1']);
    expect(lrs.stored.size).toBe(1);
  });

  it('sends the queue in batches of maxBatchSize', async () => {
    const { lrs, queue } = setup({ maxBatchSize: 2 });
    lrs.online = false;
    await queue.enqueue([statement(1), statement(2), statement(3)]);

    lrs.online = true;
    await queue.flush();

    expect(lrs.calls.map((b) => b.length)).toEqual([2, 1]);
  });

  it('drops only the statements the LRS refuses and reports them', async () => {
    const onRejected = vi.fn();
    const { lrs, queue } = setup({ onRejected });
    lrs.stored.set('taken', JSON.stringify({ different: true }));
    lrs.online = false;
    const invalid = { ...statement(2), verb: {} } as unknown as XapiStatement;
    await queue.enqueue([statement(1), invalid, { ...statement(3), id: 'taken' }, statement(4)]);

    lrs.online = true;
    const result = await queue.flush();

    expect(result.stored).toEqual(['id-1', 'id-3']);
    expect(result.rejected.map((s) => s.id)).toEqual(['id-2', 'taken']);
    expect(result.pending).toBe(0);
    expect(onRejected.mock.calls.map(([s, e]) => [s[0].id, e.status])).toEqual([
      ['id-2', 400],
      ['taken', 409],
    ]);
  });

  it('keeps the queue and throws on errors that are not a rejection', async () => {
    const queue = new OfflineXapiQueue({
      xapi: {
        storeStatements: async () => {
          throw new ScormHttpError(401, { code: 'unauthorized', message: 'token expired' }, 'Unauthorized');
        },
      },
      storage: memoryStorage(),
      flushOnOnline: false,
    });

    await expect(queue.enqueue(statement(1))).rejects.toMatchObject({ status: 401 });
    expect(queue.pending()).toBe(1);
  });

  it('refuses statements carrying attachment bodies', async () => {
    const { queue } = setup();
    const withBody = {
      ...statement(1),
      attachments: [{ usageType: 'u', display: {}, contentType: 'text/plain', length: 1, sha2: 'abc' }],
    } as XapiStatement;

    await expect(queue.enqueue(withBody)).rejects.toThrow(TypeError);
    expect(queue.pending()).toBe(0);
  });

  it('notifies subscribers when the queue changes', async () => {
    const { lrs, queue } = setup();
    lrs.online = false;
    const seen: number[] = [];
    const unsubscribe = queue.subscribe(() => seen.push(queue.pending()));

    await queue.enqueue(statement(1));
    queue.clear();
    unsubscribe();
    await queue.enqueue(statement(2));

    expect(seen).toEqual([1, 0]);
  });
});
