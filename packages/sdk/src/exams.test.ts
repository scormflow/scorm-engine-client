import { describe, expect, it, vi } from 'vitest';

import { ScormClient } from './client.js';
import { isLessonLocked } from './entitlements.js';
import { ScormHttpError } from './errors.js';
import { ExamsClient, isExamAttemptLimitReached, isExamLocked, type ExamAttempt } from './exams.js';
import type { FetchLike } from './http/http-client.js';
import { RestTransport } from './transports/rest.js';

const BASE = 'https://engine.test/api/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const ATTEMPT: ExamAttempt = {
  id: 'ea_1',
  examId: 'exam_1',
  learnerId: 'learner 1',
  number: 1,
  attemptId: null,
  score: 75,
  passed: true,
  results: [{ questionId: 'q1', correct: true, points: 3, earned: 3 }],
  submittedAt: '2026-11-02T09:00:00.000Z',
};

function setup(respond: (url: string, init: RequestInit) => Response = () => jsonResponse(ATTEMPT), retries = 0) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  });
  const opts = { baseUrl: BASE, apiKey: 'sk_test', fetch, retries, retryBaseMs: 1 };
  return { client: new ExamsClient(opts), calls, fetch };
}

const body = (init: RequestInit) => JSON.parse(String(init.body));

describe('ExamsClient', () => {
  it('authors, reads, submits and lists attempts on the right routes', async () => {
    const { client, calls } = setup();
    await client.create({
      scope: 'chapter',
      parentId: 'chapter_1',
      title: 'Basics quiz',
      questions: [{ id: 'q1', type: 'true_false', prompt: 'Passwords may be shared.', answer: false }],
      passingScore: 80,
      accessTier: 'free',
    });
    await client.list('topic_1');
    await client.get('exam/1');
    await client.get('exam_1', { includeAnswers: true });
    await client.update('exam_1', { maxAttempts: null });
    await client.submit('exam_1', { learnerId: 'learner 1', answers: { q1: false, q2: null } });
    await client.attempts('exam_1', { learnerId: 'learner 1' });
    await client.delete('exam_1');

    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual([
      'POST /exams',
      'GET /exams?topicId=topic_1',
      'GET /exams/exam%2F1',
      'GET /exams/exam_1?includeAnswers=true',
      'PATCH /exams/exam_1',
      'POST /exams/exam_1/attempts',
      'GET /exams/exam_1/attempts?learnerId=learner+1',
      'DELETE /exams/exam_1',
    ]);
    expect(body(calls[0]!.init)).toMatchObject({ scope: 'chapter', parentId: 'chapter_1', accessTier: 'free' });
    expect(body(calls[4]!.init)).toEqual({ maxAttempts: null });
    expect(body(calls[5]!.init)).toEqual({ learnerId: 'learner 1', answers: { q1: false, q2: null } });
  });

  it('never retries a submission, so a flaky engine cannot use up an attempt twice', async () => {
    const { client, fetch } = setup(() => jsonResponse({ code: 'unavailable', message: 'x' }, 503), 3);
    await expect(client.submit('exam_1', { learnerId: 'l', answers: {} })).rejects.toBeInstanceOf(ScormHttpError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('tells a locked exam and a used-up attempt limit apart from a locked lesson', async () => {
    const { client } = setup(() =>
      jsonResponse(
        {
          code: 'locked',
          message: 'This exam needs an active entitlement for its topic',
          details: { examId: 'exam_1', topicId: 'topic_1' },
        },
        403,
      ),
    );
    const locked = await client.submit('exam_1', { learnerId: 'l', answers: {} }).catch((e) => e);
    expect(isExamLocked(locked)).toBe(true);
    expect(isLessonLocked(locked)).toBe(false);
    expect(isExamLocked(new ScormHttpError(403, { code: 'locked', details: { lessonId: 'lesson_1' } }, 'x'))).toBe(
      false,
    );

    const limit = new ScormHttpError(409, { code: 'max_attempts_reached', details: { maxAttempts: 1 } }, 'x');
    expect(isExamAttemptLimitReached(limit)).toBe(true);
    expect(isExamAttemptLimitReached(locked)).toBe(false);
  });

  it('authors a SCORM package exam and recognises its refused launches', async () => {
    const { client, calls } = setup();
    await client.create({ scope: 'topic', parentId: 'topic_1', title: 'Final', courseId: 'course_1', passingScore: 80 });
    expect(body(calls[0]!.init)).toEqual({
      scope: 'topic',
      parentId: 'topic_1',
      title: 'Final',
      courseId: 'course_1',
      passingScore: 80,
    });

    const refusals = [
      jsonResponse({ code: 'locked', message: 'x', details: { examId: 'exam_1', topicId: 'topic_1' } }, 403),
      jsonResponse({ code: 'max_attempts_reached', message: 'x', details: { examId: 'exam_1', maxAttempts: 1 } }, 409),
    ];
    const transport = new RestTransport({ baseUrl: BASE, fetch: async () => refusals.shift()!, retries: 0 });
    const locked = await transport.startAttempt('course_1', { learnerId: 'l' }).catch((e) => e);
    expect(isExamLocked(locked)).toBe(true);
    expect(isLessonLocked(locked)).toBe(false);
    const spent = await transport.startAttempt('course_1', { learnerId: 'l' }).catch((e) => e);
    expect(isExamAttemptLimitReached(spent)).toBe(true);
  });

  it('is exposed on ScormClient over the shared HTTP client', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk_test' });
    expect(client.exams).toBeInstanceOf(ExamsClient);
    expect(client.exams.http).toBe(client.http);
  });
});
