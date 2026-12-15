import { describe, expect, it, vi } from 'vitest';

import { ScormClient } from './client.js';
import { ScormHttpError } from './errors.js';
import type { FetchLike } from './http/http-client.js';
import { TincanClient } from './tincan.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('TincanClient', () => {
  it('hits the /tincan REST surface with the API key', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse({ id: 'c1' }));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', apiKey: 'k', fetch: fetchMock, retries: 0 });

    await client.listCourses();
    await client.getCourse('c/1');
    await client.importCourse(new Blob(['zip-bytes']), { title: 'Fire Safety' });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.deleteCourse('c1');

    const urls = fetchMock.mock.calls.map((c) => [c[1].method, c[0]]);
    expect(urls).toEqual([
      ['GET', 'https://e/api/v1/tincan/courses'],
      ['GET', 'https://e/api/v1/tincan/courses/c%2F1'],
      ['POST', 'https://e/api/v1/tincan/courses'],
      ['DELETE', 'https://e/api/v1/tincan/courses/c1'],
    ]);
    const form = fetchMock.mock.calls[2]![1].body as FormData;
    expect(form.get('title')).toBe('Fire Safety');
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect((fetchMock.mock.calls[0]![1].headers as Record<string, string>)['X-API-Key']).toBe('k');
  });

  it('surfaces a rejected package as a ScormHttpError with the engine code', async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      jsonResponse({ code: 'missing_launch_file', message: "Launch file 'index_lms.html' is not in the package" }, 422),
    );
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    const err = await client.importCourse(new Blob(['zip-bytes'])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScormHttpError);
    expect(err).toMatchObject({ status: 422, code: 'missing_launch_file' });
  });

  it('posts a launch with the learner and optional registration', async () => {
    const result = {
      url: 'https://e/api/v1/tincan/content/t/story.html?endpoint=x&auth=Basic%20y',
      registration: '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7',
      expiresAt: '2026-12-01T12:00:00.000Z',
    };
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse(result));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.launch('c/1', { learnerId: 'u-42', registration: result.registration })).toEqual(result);
    await client.launch('c1', { actor: { mbox: 'mailto:ada@example.com' } });

    expect(fetchMock.mock.calls.map((c) => [c[1].method, c[0], JSON.parse(c[1].body as string)])).toEqual([
      ['POST', 'https://e/api/v1/tincan/courses/c%2F1/launch', { learnerId: 'u-42', registration: result.registration }],
      ['POST', 'https://e/api/v1/tincan/courses/c1/launch', { actor: { mbox: 'mailto:ada@example.com' } }],
    ]);
  });

  it('surfaces a bad registration as a ScormHttpError', async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      jsonResponse({ code: 'invalid_registration', message: 'registration must be a UUID' }, 400),
    );
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    const err = await client.launch('c1', { learnerId: 'u-42', registration: 'attempt-1' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'invalid_registration' });
  });

  it('reads a registration and surfaces one with no statements as a 404', async () => {
    const registration = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7';
    const progress = {
      registration,
      courseId: 'c1',
      actor: { mbox: 'mailto:ada@example.com' },
      completed: true,
      success: null,
      score: null,
      statementCount: 2,
      firstStatementAt: '2026-12-01T10:00:00.000Z',
      lastStatementAt: '2026-12-01T10:20:00.000Z',
    };
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(progress))
      .mockResolvedValueOnce(jsonResponse({ code: 'registration_not_found', message: 'No statements for this registration' }, 404));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.getRegistration('c/1', registration)).toEqual(progress);
    const err = await client.getRegistration('c1', registration).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: 'registration_not_found' });
    expect(fetchMock.mock.calls[0]![0]).toBe(`https://e/api/v1/tincan/courses/c%2F1/registrations/${registration}`);
    expect(fetchMock.mock.calls[0]![1].method).toBe('GET');
  });

  it('lists registrations, passing limit only when given', async () => {
    const page = { data: [], pagination: { nextCursor: null, hasMore: false } };
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse(page));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.listRegistrations('c/1')).toEqual(page);
    await client.listRegistrations('c1', { limit: 10 });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://e/api/v1/tincan/courses/c%2F1/registrations',
      'https://e/api/v1/tincan/courses/c1/registrations?limit=10',
    ]);
  });

  it('filters registrations by actor or learnerId', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse({ data: [], pagination: { nextCursor: null, hasMore: false } }));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    await client.listRegistrations('c1', { actor: { mbox: 'mailto:ada@example.com' } });
    await client.listRegistrations('c1', { learnerId: 'u-42', limit: 5 });
    const urls = fetchMock.mock.calls.map((c) => new URL(c[0] as string));
    expect(JSON.parse(urls[0]!.searchParams.get('agent')!)).toEqual({ mbox: 'mailto:ada@example.com' });
    expect(urls[0]!.searchParams.has('learnerId')).toBe(false);
    expect(urls[1]!.search).toBe('?learnerId=u-42&limit=5');
  });

  it('lists unstarted registrations with the same filters and surfaces a bad agent as a 400', async () => {
    const unstarted = {
      registration: '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7',
      courseId: 'c/1',
      actorIfi: 'mbox:mailto:ada@example.com',
      launchCount: 2,
      firstLaunchedAt: '2026-12-01T09:00:00.000Z',
      lastLaunchedAt: '2026-12-01T10:00:00.000Z',
    };
    const page = { data: [unstarted], pagination: { nextCursor: null, hasMore: false } };
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(page))
      .mockResolvedValueOnce(jsonResponse(page))
      .mockResolvedValueOnce(jsonResponse({ code: 'invalid_actor', message: 'agent must be an identified xAPI Agent' }, 400));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.listUnstartedRegistrations('c/1')).toEqual(page);
    await client.listUnstartedRegistrations('c1', { learnerId: 'u-42', limit: 5 });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://e/api/v1/tincan/courses/c%2F1/unstarted-registrations',
      'https://e/api/v1/tincan/courses/c1/unstarted-registrations?learnerId=u-42&limit=5',
    ]);
    const actor = { mbox: 'mailto:ada@example.com' };
    const err = await client.listUnstartedRegistrations('c1', { actor }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'invalid_actor' });
    expect(JSON.parse(new URL(fetchMock.mock.calls[2]![0] as string).searchParams.get('agent')!)).toEqual(actor);
  });

  it('fetches the course summary and surfaces an unknown course as a 404', async () => {
    const summary = {
      courseId: 'c/1',
      registrations: 3,
      unstartedRegistrations: 1,
      completed: 1,
      passed: 1,
      failed: 1,
      averageScore: 0.75,
      lastStatementAt: '2026-12-03T09:00:00.000Z',
    };
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(summary))
      .mockResolvedValueOnce(jsonResponse({ code: 'course_not_found', message: 'Tin Can course not found' }, 404));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.getSummary('c/1')).toEqual(summary);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://e/api/v1/tincan/courses/c%2F1/summary');
    const err = await client.getSummary('missing').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: 'course_not_found' });
  });

  it('narrows the course summary to one learner by learnerId or actor', async () => {
    const summary = {
      courseId: 'c1',
      registrations: 1,
      unstartedRegistrations: 0,
      completed: 1,
      passed: 1,
      failed: 0,
      averageScore: 0.9,
      lastStatementAt: '2026-12-03T09:00:00.000Z',
    };
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse(summary))
      .mockResolvedValueOnce(jsonResponse({ code: 'invalid_actor', message: 'agent must be an identified xAPI Agent' }, 400));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.getSummary('c1', { learnerId: 'u-42' })).toEqual(summary);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://e/api/v1/tincan/courses/c1/summary?learnerId=u-42');
    const actor = { mbox: 'mailto:ada@example.com' };
    const err = await client.getSummary('c1', { actor }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'invalid_actor' });
    expect(JSON.parse(new URL(fetchMock.mock.calls[1]![0] as string).searchParams.get('agent')!)).toEqual(actor);
  });

  it('revokes a registration and surfaces one never launched as a 404', async () => {
    const registration = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7';
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ registration, revoked: 2 }))
      .mockResolvedValueOnce(jsonResponse({ code: 'registration_not_found', message: 'No launches for this registration' }, 404));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.revokeRegistration('c/1', registration)).toEqual({ registration, revoked: 2 });
    expect(fetchMock.mock.calls[0]![0]).toBe(`https://e/api/v1/tincan/courses/c%2F1/registrations/${registration}/revoke`);
    expect(fetchMock.mock.calls[0]![1].method).toBe('POST');
    const err = await client.revokeRegistration('c1', registration).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: 'registration_not_found' });
  });

  it('lists the launches of a registration and surfaces one never launched as a 404', async () => {
    const registration = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7';
    const launch = {
      id: 'b2c3d4e5-6f70-4a81-92b3-c4d5e6f7a8b9',
      createdAt: '2026-12-07T10:00:00.000Z',
      expiresAt: '2026-12-07T18:00:00.000Z',
      revokedAt: null,
    };
    const fetchMock = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(jsonResponse({ data: [launch] }))
      .mockResolvedValueOnce(jsonResponse({ code: 'registration_not_found', message: 'No launches for this registration' }, 404));
    const client = new TincanClient({ baseUrl: 'https://e/api/v1', fetch: fetchMock, retries: 0 });

    expect(await client.listLaunches('c/1', registration)).toEqual({ data: [launch] });
    expect(fetchMock.mock.calls[0]![0]).toBe(`https://e/api/v1/tincan/courses/c%2F1/registrations/${registration}/launches`);
    expect(fetchMock.mock.calls[0]![1].method).toBe('GET');
    const err = await client.listLaunches('c1', registration).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404, code: 'registration_not_found' });
  });

  it('is exposed on ScormClient sharing its HttpClient', () => {
    const client = new ScormClient({ baseUrl: 'https://e/api/v1' });
    expect(client.tincan).toBeInstanceOf(TincanClient);
    expect(client.tincan.http).toBe(client.http);
  });
});
