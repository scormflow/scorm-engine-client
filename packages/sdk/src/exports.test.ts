import { describe, expect, it, vi } from 'vitest';

import { ScormClient } from './client.js';
import { ScormHttpError } from './errors.js';
import { ExportsClient } from './exports.js';
import type { FetchLike } from './http/http-client.js';

const BASE = 'https://engine.test/api/v1';

function textResponse(body: string, nextCursor: string, type = 'application/x-ndjson'): Response {
  return new Response(body, { status: 200, headers: { 'content-type': type, 'x-next-cursor': nextCursor } });
}

function setup(respond: (url: string) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url));
  });
  const client = new ExportsClient({ baseUrl: BASE, apiKey: 'sk_test', fetch, retries: 0 });
  return { client, calls };
}

describe('ExportsClient', () => {
  it('lists datasets with their columns', async () => {
    const data = [{ dataset: 'attempts', columns: [{ name: 'id', type: 'string' }] }];
    const { client, calls } = setup(
      () => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } }),
    );
    expect(await client.datasets()).toEqual(data);
    expect(calls[0]!.url).toBe(`${BASE}/exports`);
    expect((calls[0]!.init.headers as Record<string, string>)['X-API-Key']).toBe('sk_test');
  });

  it('fetches a CSV page with since as an ISO string and reads the cursor header', async () => {
    const { client, calls } = setup(() => textResponse('id,courseId\na1,c1\n', 'a1', 'text/csv'));
    const page = await client.page('attempts', {
      format: 'csv',
      since: new Date('2026-11-20T00:00:00Z'),
      limit: 1,
    });
    expect(page).toEqual({ body: 'id,courseId\na1,c1\n', nextCursor: 'a1' });
    expect(calls[0]!.url).toBe(
      `${BASE}/exports/attempts?format=csv&since=2026-11-20T00%3A00%3A00.000Z&limit=1`,
    );
  });

  it('reports a null cursor on the last page', async () => {
    const { client } = setup(() => textResponse('', ''));
    expect((await client.page('certificates')).nextCursor).toBeNull();
  });

  it('iterates every row across pages', async () => {
    const { client, calls } = setup((url) =>
      url.includes('cursor=i2')
        ? textResponse('{"id":"i3","weighting":null}\n', '')
        : textResponse('{"id":"i1","weighting":1}\n{"id":"i2","weighting":0.5}\n', 'i2'),
    );
    const rows = [];
    for await (const row of client.rows('interactions', { limit: 2 })) rows.push(row);
    expect(rows).toEqual([
      { id: 'i1', weighting: 1 },
      { id: 'i2', weighting: 0.5 },
      { id: 'i3', weighting: null },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/exports/interactions?format=ndjson&limit=2`,
      `${BASE}/exports/interactions?format=ndjson&cursor=i2&limit=2`,
    ]);
  });

  it('iterates xAPI statement rows with the statement left as a JSON string', async () => {
    const line = JSON.stringify({ id: 's1', voidsStatementId: null, statement: '{"id":"s1"}' });
    const { client, calls } = setup(() => textResponse(`${line}\n`, ''));
    const rows = [];
    for await (const row of client.rows('statements', { since: '2026-11-20T00:00:00Z' })) rows.push(row);
    expect(rows).toEqual([{ id: 's1', voidsStatementId: null, statement: '{"id":"s1"}' }]);
    expect(calls[0]!.url).toBe(`${BASE}/exports/statements?format=ndjson&since=2026-11-20T00%3A00%3A00Z`);
  });

  it('pushes a dataset with since as an ISO string and does not retry a failed run', async () => {
    const push = {
      dataset: 'attempts',
      format: 'csv',
      since: '2026-11-20T00:00:00.000Z',
      runAt: '2026-11-24T01:02:03.456Z',
      prefix: 'tenants/t1/exports/attempts/2026-11-24T01-02-03-456Z',
      rows: 2,
      files: [{ key: 'tenants/t1/exports/attempts/2026-11-24T01-02-03-456Z/part-00000.csv', rows: 2, bytes: 90 }],
    };
    const { client, calls } = setup(
      () => new Response(JSON.stringify(push), { status: 201, headers: { 'content-type': 'application/json' } }),
    );
    expect(await client.push('attempts', { format: 'csv', since: new Date('2026-11-20T00:00:00Z') })).toEqual(push);
    expect(calls[0]!.url).toBe(`${BASE}/exports/attempts/push`);
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ format: 'csv', since: '2026-11-20T00:00:00.000Z' });

    const fetch = vi.fn<FetchLike>(async () => new Response('', { status: 503 }));
    const failing = new ExportsClient({ baseUrl: BASE, apiKey: 'sk_test', fetch, retries: 3 });
    await expect(failing.push('statements')).rejects.toBeInstanceOf(ScormHttpError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('pushes Parquet part files', async () => {
    const prefix = 'tenants/t1/exports/certificates/2026-11-24T01-02-03-456Z';
    const push = {
      dataset: 'certificates',
      format: 'parquet',
      since: null,
      runAt: '2026-11-24T01:02:03.456Z',
      prefix,
      rows: 1,
      files: [{ key: `${prefix}/part-00000.parquet`, rows: 1, bytes: 2048 }],
    };
    const { client, calls } = setup(
      () => new Response(JSON.stringify(push), { status: 201, headers: { 'content-type': 'application/json' } }),
    );
    expect(await client.push('certificates', { format: 'parquet' })).toEqual(push);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ format: 'parquet' });
  });

  it('rejects an unknown dataset with dataset_not_found', async () => {
    const { client } = setup(
      () =>
        new Response(JSON.stringify({ code: 'dataset_not_found', message: 'Unknown dataset' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const err = await client.page('learners' as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScormHttpError);
    expect((err as ScormHttpError).code).toBe('dataset_not_found');
  });

  it('is exposed on ScormClient as client.exports', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk', fetch: vi.fn<FetchLike>() });
    expect(client.exports).toBeInstanceOf(ExportsClient);
    expect(client.exports.http).toBe(client.http);
  });
});
