import { describe, expect, it, vi } from 'vitest';

import type { components } from '@scormflow/types';

import { AUDIT_ACTIONS, AUDIT_ACTOR_HEADER, AuditClient, type AuditEntry } from './audit.js';
import { ScormClient } from './client.js';
import { ScormHttpError } from './errors.js';
import type { FetchLike } from './http/http-client.js';

const BASE = 'https://engine.test/api/v1';

const ENTRY: AuditEntry = {
  id: 'aud_1',
  action: 'course.delete',
  outcome: 'failure',
  statusCode: 404,
  resourceId: 'course_1',
  apiKeyId: 'key_1',
  actor: 'admin@example.com',
  method: 'DELETE',
  path: '/api/v1/courses/course_1',
  ip: '10.0.0.1',
  requestId: 'req-1',
  createdAt: '2026-10-27T09:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function setup(respond: (url: string, init: RequestInit) => Response, headers?: Record<string, string>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  });
  const client = new AuditClient({ baseUrl: BASE, apiKey: 'sk_test', fetch, retries: 0, ...(headers ? { headers } : {}) });
  return { client, calls };
}

describe('AuditClient', () => {
  it('lists with filters and pages with before', async () => {
    const { client, calls } = setup(() =>
      jsonResponse({ data: [ENTRY], pagination: { nextCursor: ENTRY.createdAt, hasMore: true } }),
    );
    const page = await client.list({ action: 'course.delete', outcome: 'failure', limit: 1 });
    expect(page.data).toEqual([ENTRY]);
    expect(calls[0]!.url).toBe(`${BASE}/audit-log?action=course.delete&outcome=failure&limit=1`);

    await client.list({ resourceId: 'course_1', before: page.pagination.nextCursor! });
    expect(calls[1]!.url).toBe(`${BASE}/audit-log?resourceId=course_1&before=2026-10-27T09%3A00%3A00.000Z`);
    await client.list();
    expect(calls[2]!.url).toBe(`${BASE}/audit-log`);
  });

  it('exports CSV and lists the recorded actions', async () => {
    const { client, calls } = setup((url) =>
      url.endsWith('/actions')
        ? jsonResponse({ data: [...AUDIT_ACTIONS] })
        : new Response('id,createdAt\naud_1,2026-10-27\n', { headers: { 'content-type': 'text/csv' } }),
    );
    expect(await client.listCsv({ since: '2026-10-01T00:00:00Z' })).toBe('id,createdAt\naud_1,2026-10-27\n');
    expect(calls[0]!.url).toBe(`${BASE}/audit-log?since=2026-10-01T00%3A00%3A00Z&format=csv`);
    expect((calls[0]!.init.headers as Record<string, string>)['accept']).toBe('text/csv');
    expect(await client.actions()).toContain('webhook.secret.rotate');
  });

  it('surfaces a bad filter as a ScormHttpError', async () => {
    const { client } = setup(() =>
      jsonResponse({ code: 'invalid_request', message: 'since must be an ISO timestamp' }, 400),
    );
    const err = await client.list({ since: 'yesterday' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScormHttpError);
    expect((err as ScormHttpError).code).toBe('invalid_request');
  });

  it('sends the audit actor header configured on the client', async () => {
    const { client, calls } = setup(() => jsonResponse({ data: [], pagination: { nextCursor: null, hasMore: false } }), {
      [AUDIT_ACTOR_HEADER]: 'admin@example.com',
    });
    await client.list();
    expect((calls[0]!.init.headers as Record<string, string>)['X-Audit-Actor']).toBe('admin@example.com');
  });

  it('matches the engine contract', () => {
    const actions: Array<components['schemas']['AuditAction']> = [...AUDIT_ACTIONS];
    const entry: components['schemas']['AuditEntry'] = ENTRY;
    expect(actions).toHaveLength(18);
    expect(entry.id).toBe('aud_1');
  });

  it('is exposed on ScormClient as client.audit', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk', fetch: vi.fn<FetchLike>() });
    expect(client.audit).toBeInstanceOf(AuditClient);
    expect(client.audit.http).toBe(client.http);
  });
});
