/**
 * React bindings for the course hierarchy: the tenant's topics, one topic's
 * chapter → lesson tree with authoring actions, and a learner's progress.
 * Needs a client with the API key.
 */
import { useCallback, useState } from 'react';
import type {
  Chapter,
  CreateChapterRequest,
  CreateLessonRequest,
  Lesson,
  Topic,
  TopicProgress,
  TopicTree,
  TopicsClient,
  UpdateChapterRequest,
  UpdateLessonRequest,
  UpdateTopicRequest,
} from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

/** The tenant's topics, newest first. */
export function useTopics(topics: TopicsClient): AsyncResource<{ data: Topic[] }> {
  return useAsyncResource<{ data: Topic[] }>('topics', (signal) => topics.list({ signal }), true);
}

/**
 * The learner's progress through a topic: completed lessons, chapters and
 * exams, and whether the topic is done. `refetch` after the player reports
 * completion or an exam is submitted. Idle until both ids are set.
 */
export function useTopicProgress(
  topics: TopicsClient,
  topicId: string | null | undefined,
  learnerId: string | null | undefined,
): AsyncResource<TopicProgress> {
  return useAsyncResource<TopicProgress>(
    `topic-progress:${topicId ?? ''}:${learnerId ?? ''}`,
    (signal) => topics.progress(topicId as string, learnerId as string, { signal }),
    Boolean(topicId && learnerId),
  );
}

export type TopicAction = 'update' | 'chapter' | 'lesson' | 'delete';

export interface UseTopicResult extends AsyncResource<TopicTree> {
  /** The action in flight, if any. */
  pending: TopicAction | null;
  /** The last failed action's error; cleared when the next one starts. */
  actionError: unknown;
  /** Each action refetches the tree on success and resolves null on failure (see `actionError`). */
  update: (body: UpdateTopicRequest) => Promise<TopicTree | null>;
  addChapter: (body: CreateChapterRequest) => Promise<Chapter | null>;
  updateChapter: (chapterId: string, body: UpdateChapterRequest) => Promise<Chapter | null>;
  /** Resolves true once deleted. */
  removeChapter: (chapterId: string) => Promise<boolean>;
  addLesson: (chapterId: string, body: CreateLessonRequest) => Promise<Lesson | null>;
  updateLesson: (lessonId: string, body: UpdateLessonRequest) => Promise<Lesson | null>;
  removeLesson: (lessonId: string) => Promise<boolean>;
}

/** One topic's tree plus authoring actions. Idle while `topicId` is falsy. */
export function useTopic(topics: TopicsClient, topicId: string | null | undefined): UseTopicResult {
  const tree = useAsyncResource<TopicTree>(
    `topic:${topicId ?? ''}`,
    (signal) => topics.get(topicId as string, { signal }),
    Boolean(topicId),
  );
  const [pending, setPending] = useState<TopicAction | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const { refetch } = tree;

  const run = useCallback(
    async <T>(action: TopicAction, call: () => Promise<T>): Promise<T | null> => {
      if (!topicId) return null;
      setPending(action);
      setActionError(null);
      try {
        const result = await call();
        refetch();
        return result;
      } catch (err) {
        setActionError(err);
        return null;
      } finally {
        setPending(null);
      }
    },
    [topicId, refetch],
  );

  const update = useCallback(
    (body: UpdateTopicRequest) => run('update', () => topics.update(topicId as string, body)),
    [run, topics, topicId],
  );
  const addChapter = useCallback(
    (body: CreateChapterRequest) => run('chapter', () => topics.createChapter(topicId as string, body)),
    [run, topics, topicId],
  );
  const updateChapter = useCallback(
    (chapterId: string, body: UpdateChapterRequest) => run('chapter', () => topics.updateChapter(chapterId, body)),
    [run, topics],
  );
  const removeChapter = useCallback(
    async (chapterId: string) =>
      (await run('delete', () => topics.deleteChapter(chapterId).then(() => true))) ?? false,
    [run, topics],
  );
  const addLesson = useCallback(
    (chapterId: string, body: CreateLessonRequest) => run('lesson', () => topics.createLesson(chapterId, body)),
    [run, topics],
  );
  const updateLesson = useCallback(
    (lessonId: string, body: UpdateLessonRequest) => run('lesson', () => topics.updateLesson(lessonId, body)),
    [run, topics],
  );
  const removeLesson = useCallback(
    async (lessonId: string) => (await run('delete', () => topics.deleteLesson(lessonId).then(() => true))) ?? false,
    [run, topics],
  );

  return {
    ...tree,
    pending,
    actionError,
    update,
    addChapter,
    updateChapter,
    removeChapter,
    addLesson,
    updateLesson,
    removeLesson,
  };
}
