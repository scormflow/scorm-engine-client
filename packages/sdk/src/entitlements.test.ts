import { describe, expect, it, vi } from 'vitest';

import { ScormClient } from './client.js';
import { EntitlementsClient, isLessonLocked, type Entitlement } from './entitlements.js';
import { ScormHttpError } from './errors.js';
import type { FetchLike } from './http/http-client.js';
import { isOfflineError } from './transports/offline.js';
import { RestTransport } from './transports/rest.js';

const BASE = 'https://engine.test/api/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const GRANT: Entitlement = {
  id: 'ent_1',
  learnerId: 'learner 1',
  topicId: 'topic_1',
  status: 'active',
  source: 'stripe',
  grantedAt: '2026-11-01T09:00:00.000Z',
  expiresAt: null,
  revokedAt: null,
};

function setup(respond: (url: string, init: RequestInit) => Response = () => jsonResponse(GRANT), retries = 0) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  });
  const opts = { baseUrl: BASE, apiKey: 'sk_test', fetch, retries, retryBaseMs: 1 };
  return { client: new EntitlementsClient(opts), scorm: new ScormClient(opts), calls, fetch };
}

const body = (init: RequestInit) => JSON.parse(String(init.body));

describe('EntitlementsClient', () => {
  it('grants, lists, checks and revokes on the right routes', async () => {
    const { client, calls } = setup();
    await client.grant({ learnerId: 'learner 1', topicId: 'topic_1', source: 'stripe', expiresAt: null });
    await client.list({ learnerId: 'learner 1', status: 'active' });
    await client.check({ learnerId: 'learner 1', lessonId: 'lesson_2' });
    await client.revoke('ent/1');

    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual([
      'POST /entitlements',
      'GET /entitlements?learnerId=learner+1&status=active',
      'POST /entitlements/check',
      'DELETE /entitlements/ent%2F1',
    ]);
    expect(body(calls[0]!.init)).toEqual({ learnerId: 'learner 1', topicId: 'topic_1', source: 'stripe', expiresAt: null });
    expect(body(calls[2]!.init)).toEqual({ learnerId: 'learner 1', lessonId: 'lesson_2' });
  });

  it('never retries a grant, so a flaky engine cannot record it twice', async () => {
    const { client, fetch } = setup(() => jsonResponse({ code: 'unavailable', message: 'x' }, 503), 3);
    await expect(client.grant({ learnerId: 'l', topicId: 't', source: 'admin' })).rejects.toBeInstanceOf(
      ScormHttpError,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('recognises a locked paid lesson when starting an attempt with a lessonId', async () => {
    const { calls, fetch } = setup(() =>
      jsonResponse(
        {
          code: 'locked',
          message: 'This lesson needs an active entitlement for its topic',
          details: { lessonId: 'lesson_2', topicId: 'topic_1' },
        },
        403,
      ),
    );
    const transport = new RestTransport({ baseUrl: BASE, apiKey: 'sk_test', fetch, retries: 0 });
    const err = await transport.startAttempt('course_1', { learnerId: 'l', lessonId: 'lesson_2' }).catch((e) => e);

    expect(body(calls[0]!.init)).toEqual({ learnerId: 'l', lessonId: 'lesson_2' });
    expect(isLessonLocked(err)).toBe(true);
    expect((err as ScormHttpError).details).toEqual({ lessonId: 'lesson_2', topicId: 'topic_1' });
    expect(isLessonLocked(new ScormHttpError(403, { code: 'quota_exceeded' }, 'x'))).toBe(false);
    expect(isLessonLocked(new Error('locked'))).toBe(false);
  });

  it('recognises a lesson locked mid-attempt on runtime calls, without retrying or going offline', async () => {
    const { calls, fetch } = setup(() =>
      jsonResponse({ code: 'locked', message: 'x', details: { lessonId: 'lesson_2', topicId: 'topic_1' } }, 403),
    );
    const transport = new RestTransport({ baseUrl: BASE, fetch, retries: 2, retryBaseMs: 1 });
    const errors = [
      await transport.initialize('att_1').catch((e) => e),
      await transport.commit('att_1', { 'cmi.core.lesson_location': 'p2' }).catch((e) => e),
      await transport.sync('att_1', [{ seq: 1, values: {} }]).catch((e) => e),
    ];

    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual([
      'GET /attempts/att_1/runtime',
      'POST /attempts/att_1/commit',
      'POST /attempts/att_1/sync',
    ]);
    for (const err of errors) {
      expect(isLessonLocked(err)).toBe(true);
      expect(isOfflineError(err)).toBe(false);
    }
  });

  it('reads the learner outline through client.topics', async () => {
    const { scorm, calls } = setup(() => jsonResponse({ id: 'topic_1', entitled: false, chapters: [] }));
    const outline = await scorm.topics.outline('topic_1', { learnerId: 'learner-1' });
    await scorm.topics.outline('topic_1');
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/topics/topic_1/outline?learnerId=learner-1`,
      `${BASE}/topics/topic_1/outline`,
    ]);
    expect(outline.entitled).toBe(false);
  });

  it('is exposed on ScormClient over the shared HTTP client', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk_test' });
    expect(client.entitlements).toBeInstanceOf(EntitlementsClient);
    expect(client.entitlements.http).toBe(client.http);
  });
});
