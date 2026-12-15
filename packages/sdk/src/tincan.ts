/**
 * xAPI (Tin Can) package hosting against the engine's `/tincan` REST surface:
 * import, list and delete ZIPs that carry a `tincan.xml` instead of an
 * `imsmanifest.xml`. Check an upload first with
 * `client.courses.validate(file, { accept: 'any' })`.
 */
import { HttpClient, type HttpClientOptions } from './http/http-client.js';
import type { TincanActivity } from './resources.js';

export interface TincanCourse {
  id: string;
  title: string;
  description: string | null;
  /** Id (IRI) of the activity whose `<launch>` is the entry point. */
  launchActivityId: string;
  /** Package-relative (or absolute) launch URL, as declared in `tincan.xml`. */
  launchUrl: string;
  activities: TincanActivity[];
  createdAt: string;
  updatedAt: string;
}

export interface TincanCourseList {
  data: TincanCourse[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

export class TincanClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  listCourses(options?: Signal): Promise<TincanCourseList> {
    return this.http.get<TincanCourseList>('tincan/courses', sig(options));
  }

  getCourse(courseId: string, options?: Signal): Promise<TincanCourse> {
    return this.http.get<TincanCourse>(`tincan/courses/${enc(courseId)}`, sig(options));
  }

  /**
   * Import a ZIP with `tincan.xml` at its root. A relative launch URL must name
   * a file in the package, or the engine answers `422 missing_launch_file`.
   */
  importCourse(file: Blob, options: { title?: string } & Signal = {}): Promise<TincanCourse> {
    const form = new FormData();
    form.append('file', file);
    if (options.title) form.append('title', options.title);
    return this.http.request<TincanCourse>({ path: 'tincan/courses', method: 'POST', body: form, ...sig(options) });
  }

  deleteCourse(courseId: string): Promise<void> {
    return this.http.delete<void>(`tincan/courses/${enc(courseId)}`);
  }
}
