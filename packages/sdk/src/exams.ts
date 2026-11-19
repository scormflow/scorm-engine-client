/**
 * Chapter quizzes and topic final exams against the engine's `/exams` REST
 * surface. The engine grades submissions itself: every question is
 * all-or-nothing, the score is the percentage of points earned, and an
 * attempt passes at `passingScore` or above. `paid` exams (the default) need
 * an active entitlement for the topic. All calls need the API key.
 *
 * An exam with a `courseId` is a SCORM package instead: learners take it by
 * starting an attempt on that course, and each attempt that finishes is
 * recorded as an exam attempt with the package's score and pass/fail.
 */
import { ScormHttpError } from './errors.js';
import { HttpClient, type HttpClientOptions } from './http/http-client.js';
import type { AccessTier } from './topics.js';

export type ExamScope = 'chapter' | 'topic';

export type QuestionType = 'single_choice' | 'multiple_choice' | 'true_false' | 'short_answer';

export interface ChoiceOption {
  id: string;
  text: string;
}

interface QuestionBase {
  /** Unique within the exam; answers are keyed by it. */
  id: string;
  prompt: string;
  /** Defaults to 1. */
  points?: number;
}

/**
 * A question as authored. `answer` is the correct answer — for a short answer,
 * the accepted answers, matched ignoring case and extra whitespace. The engine
 * leaves it out of exams fetched without `includeAnswers`.
 */
export type Question =
  | (QuestionBase & { type: 'single_choice'; options: ChoiceOption[]; answer?: string })
  | (QuestionBase & { type: 'multiple_choice'; options: ChoiceOption[]; answer?: string[] })
  | (QuestionBase & { type: 'true_false'; answer?: boolean })
  | (QuestionBase & { type: 'short_answer'; answer?: string[] });

export interface Exam {
  id: string;
  scope: ExamScope;
  topicId: string;
  /** Set for a chapter quiz. */
  chapterId: string | null;
  /** The SCORM package the exam is delivered as; null for engine-graded questions. */
  courseId: string | null;
  title: string;
  /** Empty for a SCORM package exam. */
  questions: Question[];
  /** Minimum score, 0–100, to pass. */
  passingScore: number;
  /** Submissions allowed per learner; null for unlimited. */
  maxAttempts: number | null;
  /** For your UI; the engine does not time submissions. */
  timeLimitMinutes: number | null;
  accessTier: AccessTier;
  createdAt: string;
  updatedAt: string;
}

export interface CreateExamRequest {
  scope: ExamScope;
  /** The chapter or topic id. */
  parentId: string;
  title: string;
  /** Deliver the exam as this SCORM package; leave out `questions` then. */
  courseId?: string;
  /** Required unless `courseId` is set. */
  questions?: Question[];
  passingScore: number;
  maxAttempts?: number | null;
  timeLimitMinutes?: number | null;
  /** Defaults to `paid`. */
  accessTier?: AccessTier;
}

export type UpdateExamRequest = Partial<Omit<CreateExamRequest, 'scope' | 'parentId' | 'courseId'>>;

/** Question id → answer; missing or `null` answers score 0. */
export type ExamAnswers = Record<string, string | string[] | boolean | null>;

export interface QuestionResult {
  questionId: string;
  correct: boolean;
  points: number;
  earned: number;
}

export interface ExamAttempt {
  id: string;
  examId: string;
  learnerId: string;
  /** The learner's 1-based submission count for the exam. */
  number: number;
  /** The SCORM attempt a package exam was taken in. */
  attemptId: string | null;
  /** Percentage of points earned, 0–100; null when a package exam reported no score. */
  score: number | null;
  passed: boolean;
  /** Empty for a SCORM package exam. */
  results: QuestionResult[];
  submittedAt: string;
}

/**
 * `data` of the `exam.passed` and `exam.failed` webhook events, and of
 * `quiz.failed`, which a failed chapter quiz sends alongside `exam.failed`.
 */
export interface ExamEventData {
  examAttemptId: string;
  examId: string;
  scope: ExamScope;
  topicId: string;
  chapterId: string | null;
  /** The SCORM attempt a package exam was taken in. */
  attemptId: string | null;
  learnerId: string;
  number: number;
  score: number | null;
  passingScore: number;
  passed: boolean;
  submittedAt: string;
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

/**
 * Submitting a paid exam, or starting an attempt on a paid package exam's
 * course, was refused: the learner has no entitlement for its topic.
 */
export function isExamLocked(err: unknown): boolean {
  return err instanceof ScormHttpError && err.status === 403 && err.code === 'locked' && !!err.details?.examId;
}

/** The learner has used every attempt the exam allows, by submission or by package launch. */
export function isExamAttemptLimitReached(err: unknown): boolean {
  return err instanceof ScormHttpError && err.status === 409 && err.code === 'max_attempts_reached';
}

export class ExamsClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** Attach a quiz to a chapter or a final exam to a topic; each has at most one. */
  create(body: CreateExamRequest, options?: Signal): Promise<Exam> {
    return this.http.post<Exam>('exams', body, sig(options));
  }

  /** A topic's chapter quizzes and final exam, without answers. */
  list(topicId: string, options?: Signal): Promise<{ data: Exam[] }> {
    return this.http.get<{ data: Exam[] }>('exams', { query: { topicId }, ...sig(options) });
  }

  /** Without answers unless `includeAnswers` is set. */
  get(examId: string, options?: Signal & { includeAnswers?: boolean }): Promise<Exam> {
    return this.http.get<Exam>(`exams/${enc(examId)}`, {
      query: { includeAnswers: options?.includeAnswers || undefined },
      ...sig(options),
    });
  }

  /** Past attempts keep the score they were graded with. */
  update(examId: string, body: UpdateExamRequest, options?: Signal): Promise<Exam> {
    return this.http.patch<Exam>(`exams/${enc(examId)}`, body, sig(options));
  }

  /** Deletes the exam and its attempts. */
  delete(examId: string): Promise<void> {
    return this.http.delete<void>(`exams/${enc(examId)}`);
  }

  /**
   * Grade a submission. Not retried, so a flaky engine cannot use up an attempt
   * twice. A package exam answers 409 `package_exam`; launch its course instead.
   */
  submit(examId: string, body: { learnerId: string; answers: ExamAnswers }, options?: Signal): Promise<ExamAttempt> {
    return this.http.post<ExamAttempt>(`exams/${enc(examId)}/attempts`, body, { retries: 0, ...sig(options) });
  }

  /** Graded attempts, newest first (up to 100). */
  attempts(examId: string, query: { learnerId?: string } = {}, options?: Signal): Promise<{ data: ExamAttempt[] }> {
    return this.http.get<{ data: ExamAttempt[] }>(`exams/${enc(examId)}/attempts`, {
      query: { ...query },
      ...sig(options),
    });
  }
}
