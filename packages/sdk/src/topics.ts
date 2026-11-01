/**
 * Course hierarchy against the engine's `/topics`, `/chapters` and `/lessons`
 * REST surface. A topic (learning path) holds ordered chapters, a chapter
 * holds ordered lessons, and each lesson launches one uploaded course. Order
 * is a 0-based `position`; sending one moves the item there and the engine
 * renumbers its siblings. All calls need the API key.
 */
import { HttpClient, type HttpClientOptions } from './http/http-client.js';

export type AccessTier = 'free' | 'paid';

export interface Topic {
  id: string;
  /** URL-safe handle, unique per tenant, e.g. `workplace-safety`. */
  slug: string;
  title: string;
  description: string | null;
  coverImageUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A topic with its chapters and their lessons, in order. */
export interface TopicTree extends Topic {
  chapters: Chapter[];
}

export interface Chapter {
  id: string;
  topicId: string;
  title: string;
  description: string | null;
  /** 0-based order within the topic. */
  position: number;
  lessons: Lesson[];
  createdAt: string;
  updatedAt: string;
}

export interface Lesson {
  id: string;
  chapterId: string;
  /** The uploaded course the lesson launches. */
  courseId: string;
  title: string;
  /** 0-based order within the chapter. */
  position: number;
  /** `paid` lessons need an entitlement for the topic (see `EntitlementsClient`). */
  accessTier: AccessTier;
  estimatedMinutes: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutlineLesson extends Lesson {
  /** Paid, and the learner holds no active entitlement for the topic. */
  locked: boolean;
}

/** The learner-facing tree from {@link TopicsClient.outline}: every lesson, with `locked`. */
export interface TopicOutline extends Topic {
  /** The learner holds an active entitlement for the topic. */
  entitled: boolean;
  chapters: Array<Omit<Chapter, 'lessons'> & { lessons: OutlineLesson[] }>;
}

export interface CreateTopicRequest {
  title: string;
  /** Derived from the title when omitted. */
  slug?: string;
  description?: string | null;
  coverImageUrl?: string | null;
}

export type UpdateTopicRequest = Partial<CreateTopicRequest>;

export interface CreateChapterRequest {
  title: string;
  description?: string | null;
  /** Where to insert it; appended when omitted or past the end. */
  position?: number;
}

export type UpdateChapterRequest = Partial<CreateChapterRequest>;

export interface CreateLessonRequest {
  courseId: string;
  /** Defaults to the course title. */
  title?: string;
  /** Defaults to `free` for the first lesson of the first chapter, `paid` otherwise. */
  accessTier?: AccessTier;
  estimatedMinutes?: number | null;
  /** Where to insert it; appended when omitted or past the end. */
  position?: number;
}

export interface UpdateLessonRequest extends Partial<CreateLessonRequest> {
  /** Move the lesson to this chapter (appended unless `position` is sent). */
  chapterId?: string;
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

export class TopicsClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** The tenant's topics, newest first, without their chapters. */
  list(options?: Signal): Promise<{ data: Topic[] }> {
    return this.http.get<{ data: Topic[] }>('topics', sig(options));
  }

  /** One topic with its full chapter → lesson tree. */
  get(topicId: string, options?: Signal): Promise<TopicTree> {
    return this.http.get<TopicTree>(`topics/${enc(topicId)}`, sig(options));
  }

  /**
   * The tree as `learnerId` sees it: locked lessons are still listed so a UI
   * can show a paywall. Without a learner every paid lesson is locked.
   */
  outline(topicId: string, query: { learnerId?: string } = {}, options?: Signal): Promise<TopicOutline> {
    return this.http.get<TopicOutline>(`topics/${enc(topicId)}/outline`, { query: { ...query }, ...sig(options) });
  }

  /** Not retried, like the other create calls below: a blind retry could create it twice. */
  create(body: CreateTopicRequest, options?: Signal): Promise<TopicTree> {
    return this.http.post<TopicTree>('topics', body, { retries: 0, ...sig(options) });
  }

  update(topicId: string, body: UpdateTopicRequest, options?: Signal): Promise<TopicTree> {
    return this.http.patch<TopicTree>(`topics/${enc(topicId)}`, body, sig(options));
  }

  /** Deletes its chapters and lessons too; the courses are kept. */
  delete(topicId: string): Promise<void> {
    return this.http.delete<void>(`topics/${enc(topicId)}`);
  }

  createChapter(topicId: string, body: CreateChapterRequest, options?: Signal): Promise<Chapter> {
    return this.http.post<Chapter>(`topics/${enc(topicId)}/chapters`, body, { retries: 0, ...sig(options) });
  }

  updateChapter(chapterId: string, body: UpdateChapterRequest, options?: Signal): Promise<Chapter> {
    return this.http.patch<Chapter>(`chapters/${enc(chapterId)}`, body, sig(options));
  }

  deleteChapter(chapterId: string): Promise<void> {
    return this.http.delete<void>(`chapters/${enc(chapterId)}`);
  }

  createLesson(chapterId: string, body: CreateLessonRequest, options?: Signal): Promise<Lesson> {
    return this.http.post<Lesson>(`chapters/${enc(chapterId)}/lessons`, body, { retries: 0, ...sig(options) });
  }

  /** Reorder, retier, rename, or move to another chapter. */
  updateLesson(lessonId: string, body: UpdateLessonRequest, options?: Signal): Promise<Lesson> {
    return this.http.patch<Lesson>(`lessons/${enc(lessonId)}`, body, sig(options));
  }

  /** Removes the lesson only; its course is kept. */
  deleteLesson(lessonId: string): Promise<void> {
    return this.http.delete<void>(`lessons/${enc(lessonId)}`);
  }
}
