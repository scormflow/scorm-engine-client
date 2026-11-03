import { describe, expect, it, vi } from 'vitest';

import { ScormClient } from './client.js';
import { ScormHttpError } from './errors.js';
import type { FetchLike } from './http/http-client.js';
import { TopicsClient, type Lesson, type TopicProgress, type TopicTree } from './topics.js';

const BASE = 'https://engine.test/api/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const LESSON: Lesson = {
  id: 'lesson_1',
  chapterId: 'chapter_1',
  courseId: 'course_1',
  title: 'Fire Extinguishers',
  position: 0,
  accessTier: 'free',
  estimatedMinutes: null,
  createdAt: '2026-10-31T09:00:00.000Z',
  updatedAt: '2026-10-31T09:00:00.000Z',
};

const TREE: TopicTree = {
  id: 'topic_1',
  slug: 'workplace-safety',
  title: 'Workplace Safety',
  description: null,
  coverImageUrl: null,
  createdAt: '2026-10-31T09:00:00.000Z',
  updatedAt: '2026-10-31T09:00:00.000Z',
  chapters: [
    {
      id: 'chapter_1',
      topicId: 'topic_1',
      title: 'Fire',
      description: null,
      position: 0,
      lessons: [LESSON],
      createdAt: '2026-10-31T09:00:00.000Z',
      updatedAt: '2026-10-31T09:00:00.000Z',
    },
  ],
};

function setup(respond: (url: string, init: RequestInit) => Response = () => jsonResponse(TREE), retries = 0) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  });
  const client = new TopicsClient({ baseUrl: BASE, apiKey: 'sk_test', fetch, retries, retryBaseMs: 1 });
  return { client, calls, fetch };
}

const body = (init: RequestInit) => JSON.parse(String(init.body));

describe('TopicsClient', () => {
  it('reads the topic list and one topic tree', async () => {
    const { client, calls } = setup((url) =>
      url.endsWith('/topics') ? jsonResponse({ data: [{ ...TREE, chapters: undefined }] }) : jsonResponse(TREE),
    );
    const list = await client.list();
    const tree = await client.get('topic 1');
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/topics`, `${BASE}/topics/topic%201`]);
    expect(list.data[0]!.slug).toBe('workplace-safety');
    expect(tree.chapters[0]!.lessons[0]!.accessTier).toBe('free');
  });

  it('sends create, update and delete calls to the right routes', async () => {
    const { client, calls } = setup((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse(LESSON),
    );
    await client.create({ title: 'Workplace Safety' });
    await client.update('topic_1', { description: null });
    await client.createChapter('topic_1', { title: 'Fire', position: 0 });
    await client.updateChapter('chapter_1', { position: 2 });
    await client.createLesson('chapter_1', { courseId: 'course_1', accessTier: 'paid' });
    await client.updateLesson('lesson_1', { chapterId: 'chapter_2', position: 0 });
    await client.deleteLesson('lesson_1');
    await client.deleteChapter('chapter_1');
    await client.delete('topic_1');

    expect(calls.map((c) => `${c.init.method} ${c.url.slice(BASE.length)}`)).toEqual([
      'POST /topics',
      'PATCH /topics/topic_1',
      'POST /topics/topic_1/chapters',
      'PATCH /chapters/chapter_1',
      'POST /chapters/chapter_1/lessons',
      'PATCH /lessons/lesson_1',
      'DELETE /lessons/lesson_1',
      'DELETE /chapters/chapter_1',
      'DELETE /topics/topic_1',
    ]);
    expect(body(calls[1]!.init)).toEqual({ description: null });
    expect(body(calls[4]!.init)).toEqual({ courseId: 'course_1', accessTier: 'paid' });
    expect(body(calls[5]!.init)).toEqual({ chapterId: 'chapter_2', position: 0 });
  });

  it("reads a learner's progress", async () => {
    const progress: TopicProgress = {
      topicId: 'topic_1',
      learnerId: 'learner 1',
      completed: false,
      completedAt: null,
      lessonsCompleted: 1,
      lessonsTotal: 1,
      finalExam: { examId: 'exam_1', passed: false, score: null, passedAt: null },
      chapters: [
        {
          chapterId: 'chapter_1',
          completed: true,
          completedAt: '2026-11-03T09:00:00.000Z',
          quiz: null,
          lessons: [
            { lessonId: 'lesson_1', courseId: 'course_1', completed: true, completedAt: '2026-11-03T09:00:00.000Z' },
          ],
        },
      ],
    };
    const { client, calls } = setup(() => jsonResponse(progress));
    expect(await client.progress('topic_1', 'learner 1')).toEqual(progress);
    expect(calls[0]!.url).toBe(`${BASE}/topics/topic_1/progress?learnerId=learner+1`);
  });

  it('never retries creates, so a flaky engine cannot duplicate a lesson', async () => {
    const { client, fetch } = setup(() => jsonResponse({ code: 'unavailable', message: 'x' }, 503), 3);
    await expect(client.createLesson('chapter_1', { courseId: 'course_1' })).rejects.toBeInstanceOf(ScormHttpError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('surfaces engine error codes', async () => {
    const { client } = setup(() =>
      jsonResponse({ code: 'topic_slug_taken', message: 'Another topic already uses the slug "safety"' }, 409),
    );
    const err = await client.create({ title: 'Safety', slug: 'safety' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScormHttpError);
    expect((err as ScormHttpError).status).toBe(409);
    expect((err as ScormHttpError).code).toBe('topic_slug_taken');
  });

  it('is exposed on ScormClient over the shared HTTP client', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk_test' });
    expect(client.topics).toBeInstanceOf(TopicsClient);
    expect(client.topics.http).toBe(client.http);
  });
});
