/**
 * The compliance audit log against the engine's `/audit-log` REST surface.
 *
 * The engine records every administrative request made with an API key —
 * course uploads, deletions, releases and rollbacks, cmi5 imports and waivers,
 * certificate issue and revocation, webhook and AI provider changes — refused
 * ones included. Reads need the API key and are never recorded.
 *
 * An API key usually belongs to your backend, not a person. To record who
 * asked, send their id in {@link AUDIT_ACTOR_HEADER}, e.g. a client per request:
 * `new ScormClient({ ...opts, headers: { [AUDIT_ACTOR_HEADER]: user.email } })`.
 */
import { HttpClient, type HttpClientOptions } from './http/http-client.js';

/** Request header naming the person behind an API-key call; the engine keeps 200 characters. */
export const AUDIT_ACTOR_HEADER = 'X-Audit-Actor';

export const AUDIT_ACTIONS = [
  'course.create',
  'course.delete',
  'course.version.publish',
  'course.version.update',
  'course.rollback',
  'cmi5.course.create',
  'cmi5.course.delete',
  'cmi5.registration.waive',
  'certificate.issue',
  'certificate.revoke',
  'attestation.revoke',
  'webhook.create',
  'webhook.update',
  'webhook.delete',
  'webhook.secret.rotate',
  'webhook.test',
  'webhook.delivery.retry',
  'ai.provider.update',
  'ai.provider.delete',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  id: string;
  action: AuditAction;
  /** `failure` when the engine answered 4xx or 5xx. */
  outcome: 'success' | 'failure';
  statusCode: number;
  /** The id in the request path, or the created resource's id. */
  resourceId: string | null;
  /** The API key that made the request. */
  apiKeyId: string;
  /** The {@link AUDIT_ACTOR_HEADER} value, if one was sent. */
  actor: string | null;
  method: string;
  /** Request path without the query string. */
  path: string;
  ip: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface AuditQuery {
  action?: AuditAction;
  resourceId?: string;
  apiKeyId?: string;
  /** Exact {@link AUDIT_ACTOR_HEADER} value. */
  actor?: string;
  outcome?: 'success' | 'failure';
  /** ISO timestamp; entries at or after it. */
  since?: string;
  /** ISO timestamp; entries before it. Pass the previous page's `pagination.nextCursor` to page. */
  before?: string;
  /** 1–1000, default 50. */
  limit?: number;
}

export interface AuditList {
  /** Newest first. */
  data: AuditEntry[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});

export class AuditClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** One page of the audit log, newest first. */
  list(query: AuditQuery = {}, options?: Signal): Promise<AuditList> {
    return this.http.get<AuditList>('audit-log', { query: { ...query }, ...sig(options) });
  }

  /** The same page as CSV text, for export. */
  async listCsv(query: AuditQuery = {}, options?: Signal): Promise<string> {
    const res = await this.http.raw({
      method: 'GET',
      path: 'audit-log',
      query: { ...query, format: 'csv' },
      headers: { accept: 'text/csv' },
      ...sig(options),
    });
    return res.text();
  }

  /** The actions this engine records. */
  async actions(options?: Signal): Promise<string[]> {
    const res = await this.http.get<{ data: string[] }>('audit-log/actions', sig(options));
    return res.data;
  }
}
