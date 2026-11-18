import { describe, expect, it, vi } from 'vitest';

import { ScormClient } from './client.js';
import { DispatchesClient, isDispatchInactive, type Dispatch } from './dispatches.js';
import { ScormHttpError } from './errors.js';
import type { FetchLike } from './http/http-client.js';
import { isOfflineError } from './transports/offline.js';
import { RestTransport } from './transports/rest.js';

const BASE = 'https://engine.test/api/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const DISPATCH: Dispatch = {
  id: 'd_1',
  lessonId: 'lesson_1',
  chapterId: null,
  topicId: null,
  groupId: null,
  key: 'dk_abc',
  status: 'active',
  enabled: true,
  allowedDomains: ['lms.acme.com'],
  maxRegistrations: 500,
  registrations: 0,
  expiresAt: null,
  revokedAt: null,
  createdAt: '2026-11-07T09:00:00.000Z',
  updatedAt: '2026-11-07T09:00:00.000Z',
};

const INACTIVE = { code: 'dispatch_inactive', message: 'This dispatch is revoked', details: { dispatchId: 'd_1', status: 'revoked' } };

function setup(respond: (url: string, init: RequestInit) => Response = () => jsonResponse(DISPATCH), retries = 0) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  });
  const opts = { baseUrl: BASE, apiKey: 'sk_test', fetch, retries, retryBaseMs: 1 };
  return { client: new DispatchesClient(opts), calls, fetch };
}

const body = (init: RequestInit) => JSON.parse(String(init.body));

describe('DispatchesClient', () => {
  it('creates, lists, reads, updates and revokes on the right routes', async () => {
    const { client, calls } = setup();
    await client.create({ lessonId: 'lesson_1', allowedDomains: ['lms.acme.com'], maxRegistrations: 500 });
    await client.list({ lessonId: 'lesson_1' });
    await client.list();
    await client.get('d/1');
    await client.update('d_1', { enabled: false, rotateKey: true });
    await client.revoke('d_1');

    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual([
      'POST /dispatches',
      'GET /dispatches?lessonId=lesson_1',
      'GET /dispatches',
      'GET /dispatches/d%2F1',
      'PATCH /dispatches/d_1',
      'DELETE /dispatches/d_1',
    ]);
    expect(body(calls[0]!.init)).toEqual({ lessonId: 'lesson_1', allowedDomains: ['lms.acme.com'], maxRegistrations: 500 });
    expect(body(calls[4]!.init)).toEqual({ enabled: false, rotateKey: true });
  });

  it('never retries a create, so a flaky engine cannot make two dispatches or groups', async () => {
    const { client, fetch } = setup(() => jsonResponse({ code: 'unavailable', message: 'x' }, 503), 3);
    await expect(client.create({ lessonId: 'lesson_1' })).rejects.toBeInstanceOf(ScormHttpError);
    await expect(client.createGroup({ lessonId: 'lesson_1', name: 'Fleet' })).rejects.toBeInstanceOf(ScormHttpError);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('manages dispatch groups and adds dispatches to them', async () => {
    const { client, calls } = setup();
    await client.createGroup({ lessonId: 'lesson_1', name: 'Fleet' });
    await client.create({ groupId: 'g_1' });
    await client.list({ groupId: 'g_1' });
    await client.listGroups({ lessonId: 'lesson_1' });
    await client.getGroup('g/1');
    await client.updateGroup('g_1', { enabled: false, rotateKeys: true });
    await client.revokeGroup('g_1');

    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual([
      'POST /dispatch-groups',
      'POST /dispatches',
      'GET /dispatches?groupId=g_1',
      'GET /dispatch-groups?lessonId=lesson_1',
      'GET /dispatch-groups/g%2F1',
      'PATCH /dispatch-groups/g_1',
      'DELETE /dispatch-groups/g_1',
    ]);
    expect(body(calls[0]!.init)).toEqual({ lessonId: 'lesson_1', name: 'Fleet' });
    expect(body(calls[1]!.init)).toEqual({ groupId: 'g_1' });
    expect(body(calls[5]!.init)).toEqual({ enabled: false, rotateKeys: true });
  });

  it('reads per-portal and group analytics', async () => {
    const portal = { dispatchId: 'd_1', portal: 'lms.acme.com', users: 2, avgCompletionPct: 75, certificatesIssued: 1 };
    const target = { lessonId: 'lesson_1', chapterId: null, topicId: null };
    const fleet = {
      groupId: 'g_1',
      lessonId: 'lesson_1',
      topicId: null,
      totals: { portals: 1, users: 2, avgCompletionPct: 75, certificatesIssued: 1 },
      portals: [portal],
    };
    const { client, calls } = setup((url) =>
      jsonResponse(url.includes('dispatch-groups') ? fleet : { ...portal, ...target, groupId: 'g_1' }),
    );
    expect(await client.analytics('d_1')).toEqual({ ...portal, ...target, groupId: 'g_1' });
    expect(await client.groupAnalytics('g_1')).toEqual(fleet);
    expect(calls.map((c) => c.url.slice(BASE.length))).toEqual([
      '/analytics/dispatches/d_1',
      '/analytics/dispatch-groups/g_1',
    ]);
  });

  it('dispatches a topic and launches one of its lessons', async () => {
    const topicDispatch = { ...DISPATCH, lessonId: null, topicId: 'topic_1' };
    const launched = { attemptId: 'att_2', resumed: false, version: 'SCORM_1_2', token: 't', expiresAt: 'x', playUrl: 'p' };
    const { client, calls } = setup((url) => jsonResponse(url.endsWith('/launch') ? launched : topicDispatch, 201));

    expect(await client.create({ topicId: 'topic_1' })).toEqual(topicDispatch);
    await client.list({ topicId: 'topic_1' });
    await client.launch('d_1', { key: 'dk_abc', learnerId: 'u-1', lessonId: 'lesson_2' });
    expect(body(calls[0]!.init)).toEqual({ topicId: 'topic_1' });
    expect(calls[1]!.url).toBe(`${BASE}/dispatches?topicId=topic_1`);
    expect(body(calls[2]!.init)).toEqual({ key: 'dk_abc', learnerId: 'u-1', lessonId: 'lesson_2' });
  });

  it('dispatches a chapter and launches one of its lessons', async () => {
    const chapterDispatch = { ...DISPATCH, lessonId: null, chapterId: 'chapter_1' };
    const launched = { attemptId: 'att_3', resumed: false, version: 'SCORM_2004_4', token: 't', expiresAt: 'x', playUrl: 'p' };
    const { client, calls } = setup((url) => jsonResponse(url.endsWith('/launch') ? launched : chapterDispatch, 201));

    expect(await client.create({ chapterId: 'chapter_1' })).toEqual(chapterDispatch);
    await client.list({ chapterId: 'chapter_1' });
    expect(await client.launch('d_1', { key: 'dk_abc', learnerId: 'u-1', lessonId: 'lesson_2' })).toEqual(launched);
    expect(body(calls[0]!.init)).toEqual({ chapterId: 'chapter_1' });
    expect(calls[1]!.url).toBe(`${BASE}/dispatches?chapterId=chapter_1`);
    expect(body(calls[2]!.init)).toEqual({ key: 'dk_abc', learnerId: 'u-1', lessonId: 'lesson_2' });
  });

  it('groups the dispatches of a topic', async () => {
    const group = { id: 'g_2', lessonId: null, chapterId: null, topicId: 'topic_1', name: 'Fleet', dispatches: 0, active: 0, createdAt: 'x', updatedAt: 'x' };
    const { client, calls } = setup(() => jsonResponse(group, 201));

    expect(await client.createGroup({ topicId: 'topic_1', name: 'Fleet' })).toEqual(group);
    await client.create({ groupId: 'g_2', topicId: 'topic_1' });
    await client.listGroups({ topicId: 'topic_1' });
    expect(body(calls[0]!.init)).toEqual({ topicId: 'topic_1', name: 'Fleet' });
    expect(body(calls[1]!.init)).toEqual({ groupId: 'g_2', topicId: 'topic_1' });
    expect(calls[2]!.url).toBe(`${BASE}/dispatch-groups?topicId=topic_1`);
  });

  it('groups the dispatches of a chapter and reports on them', async () => {
    const group = { id: 'g_3', lessonId: null, chapterId: 'chapter_1', topicId: null, name: 'Fleet', dispatches: 0, active: 0, createdAt: 'x', updatedAt: 'x' };
    const report = {
      groupId: 'g_3',
      lessonId: null,
      chapterId: 'chapter_1',
      topicId: null,
      totals: { portals: 0, users: 0, avgCompletionPct: 0, certificatesIssued: 0 },
      portals: [],
    };
    const { client, calls } = setup((url) => jsonResponse(url.includes('/analytics/') ? report : group, 201));

    expect(await client.createGroup({ chapterId: 'chapter_1', name: 'Fleet' })).toEqual(group);
    await client.create({ groupId: 'g_3', chapterId: 'chapter_1' });
    await client.listGroups({ chapterId: 'chapter_1' });
    expect(await client.groupAnalytics('g_3')).toEqual(report);
    expect(body(calls[0]!.init)).toEqual({ chapterId: 'chapter_1', name: 'Fleet' });
    expect(body(calls[1]!.init)).toEqual({ groupId: 'g_3', chapterId: 'chapter_1' });
    expect(calls[2]!.url).toBe(`${BASE}/dispatch-groups?chapterId=chapter_1`);
    expect(calls[3]!.url).toBe(`${BASE}/analytics/dispatch-groups/g_3`);
  });

  it('downloads the package as a zip Blob', async () => {
    const { client, calls } = setup(
      () => new Response(new Uint8Array([0x50, 0x4b, 3, 4]), { headers: { 'content-type': 'application/zip' } }),
    );
    const zip = await client.download('d_1');
    expect(calls[0]!.url).toBe(`${BASE}/dispatches/d_1/download`);
    expect(new Headers(calls[0]!.init.headers).get('accept')).toBe('application/zip');
    expect(zip.type).toBe('application/zip');
    expect(zip.size).toBe(4);
  });

  it('asks for the content to be embedded and surfaces why it cannot be', async () => {
    let sent = 0;
    const { client, calls } = setup(() =>
      sent++ === 0
        ? new Response(new Uint8Array([0x50, 0x4b, 3, 4]), { headers: { 'content-type': 'application/zip' } })
        : jsonResponse(
            {
              code: 'content_not_embeddable',
              message: "The course's release has no file list to embed; publish a new release of it first",
              details: { courseId: 'c_1' },
            },
            409,
          ),
    );
    expect((await client.download('d_1', { embed: true })).size).toBe(4);
    expect(calls[0]!.url).toBe(`${BASE}/dispatches/d_1/download?embed=1`);

    const err = await client.download('d_1', { embed: true }).catch((e) => e);
    expect(err).toBeInstanceOf(ScormHttpError);
    expect(err).toMatchObject({ status: 409, code: 'content_not_embeddable', details: { courseId: 'c_1' } });
  });

  it('launches with the dispatch key and recognises an inactive dispatch', async () => {
    const launched = { attemptId: 'att_1', resumed: false, version: 'SCORM_1_2', token: 't', expiresAt: 'x', playUrl: 'p' };
    const ok = setup(() => jsonResponse(launched, 201));
    expect(await ok.client.launch('d_1', { key: 'dk_abc', learnerId: 'u-1', learnerName: 'Ada' })).toEqual(launched);
    expect(ok.calls[0]!.url).toBe(`${BASE}/dispatches/d_1/launch`);
    expect(body(ok.calls[0]!.init)).toEqual({ key: 'dk_abc', learnerId: 'u-1', learnerName: 'Ada' });

    const refused = setup(() => jsonResponse(INACTIVE, 403));
    const err = await refused.client.launch('d_1', { key: 'dk_abc', learnerId: 'u-1' }).catch((e) => e);
    expect(isDispatchInactive(err)).toBe(true);
    expect((err as ScormHttpError).details).toEqual({ dispatchId: 'd_1', status: 'revoked' });
    expect(isDispatchInactive(new ScormHttpError(403, { code: 'locked' }, 'x'))).toBe(false);
    expect(isDispatchInactive(new Error('dispatch_inactive'))).toBe(false);
  });

  it('recognises a dispatch cut off mid-attempt on runtime calls, without retrying or going offline', async () => {
    const { calls, fetch } = setup(() => jsonResponse(INACTIVE, 403));
    const transport = new RestTransport({ baseUrl: BASE, fetch, retries: 2, retryBaseMs: 1 });
    const errors = [
      await transport.initialize('att_1').catch((e) => e),
      await transport.commit('att_1', { 'cmi.core.lesson_location': 'p2' }).catch((e) => e),
      await transport.sync('att_1', [{ seq: 1, values: {} }]).catch((e) => e),
    ];
    expect(calls).toHaveLength(3);
    for (const err of errors) {
      expect(isDispatchInactive(err)).toBe(true);
      expect(isOfflineError(err)).toBe(false);
    }
  });

  it('is exposed on ScormClient over the shared HTTP client', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk_test' });
    expect(client.dispatches).toBeInstanceOf(DispatchesClient);
    expect(client.dispatches.http).toBe(client.http);
  });
});
