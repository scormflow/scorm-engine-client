/**
 * React bindings for engine-graded exams: an exam's questions (without
 * answers unless asked) and a learner's graded attempts with a `submit`
 * action. Need a client with the API key.
 */
import { useCallback, useState } from 'react';
import type { Exam, ExamAnswers, ExamAttempt, ExamsClient } from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

/** An exam's questions; answers only with `includeAnswers`. Idle while `examId` is falsy. */
export function useExam(
  exams: ExamsClient,
  examId: string | null | undefined,
  options: { includeAnswers?: boolean } = {},
): AsyncResource<Exam> {
  const includeAnswers = options.includeAnswers ?? false;
  return useAsyncResource<Exam>(
    `exam:${examId ?? ''}:${includeAnswers}`,
    (signal) => exams.get(examId as string, { includeAnswers, signal }),
    Boolean(examId),
  );
}

export interface UseExamAttemptsResult extends AsyncResource<{ data: ExamAttempt[] }> {
  submitting: boolean;
  /** The last failed submission's error (see `isExamLocked`, `isExamAttemptLimitReached`). */
  actionError: unknown;
  /** Grades the answers; refetches on success, resolves null on failure. */
  submit: (answers: ExamAnswers) => Promise<ExamAttempt | null>;
}

/** A learner's graded attempts at an exam, newest first. Idle while `examId` or `learnerId` is falsy. */
export function useExamAttempts(
  exams: ExamsClient,
  examId: string | null | undefined,
  learnerId: string | null | undefined,
): UseExamAttemptsResult {
  const list = useAsyncResource<{ data: ExamAttempt[] }>(
    `exam-attempts:${examId ?? ''}:${learnerId ?? ''}`,
    (signal) => exams.attempts(examId as string, { learnerId: learnerId as string }, { signal }),
    Boolean(examId && learnerId),
  );
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const { refetch } = list;

  const submit = useCallback(
    async (answers: ExamAnswers): Promise<ExamAttempt | null> => {
      if (!examId || !learnerId) return null;
      setSubmitting(true);
      setActionError(null);
      try {
        const attempt = await exams.submit(examId, { learnerId, answers });
        refetch();
        return attempt;
      } catch (err) {
        setActionError(err);
        return null;
      } finally {
        setSubmitting(false);
      }
    },
    [exams, examId, learnerId, refetch],
  );

  return { ...list, submitting, actionError, submit };
}
