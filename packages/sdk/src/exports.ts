/**
 * Warehouse exports against the engine's `/exports` REST surface: attempts,
 * interactions, certificates and xAPI statements as flat NDJSON or CSV tables,
 * paged by id.
 * Pass `since` (the start of your previous run) for an incremental load and
 * upsert on `id`. Every call needs the API key, so use this from a server.
 */
import { HttpClient, type HttpClientOptions } from './http/http-client.js';

export type ExportDataset = 'attempts' | 'interactions' | 'certificates' | 'statements';

export type ExportFormat = 'ndjson' | 'csv';

/** Parquet is only written by `push`, never served page by page. */
export type ExportPushFormat = ExportFormat | 'parquet';

export interface ExportColumn {
  name: string;
  /** `timestamp` values are ISO 8601 UTC strings. */
  type: 'string' | 'integer' | 'number' | 'timestamp';
}

export interface ExportDatasetInfo {
  dataset: ExportDataset;
  /** Row keys / CSV header, in order. */
  columns: ExportColumn[];
}

export interface ExportQuery {
  /** Only rows created or changed at or after this time. */
  since?: string | Date;
  /** The previous page's `nextCursor`. */
  cursor?: string;
  /** Rows per page, 1–10000 (engine default 1000). */
  limit?: number;
}

export interface ExportPage {
  /** NDJSON lines or CSV text (with a header row), as the engine sent it. */
  body: string;
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

export type ExportRow = Record<string, string | number | null>;

export interface ExportPushFile {
  /** Storage key, beneath the engine's `STORAGE_PREFIX` if it has one. */
  key: string;
  rows: number;
  bytes: number;
}

export interface ExportPush {
  dataset: ExportDataset;
  format: ExportPushFormat;
  since: string | null;
  /** When the run started; pass it as `since` on the next run. */
  runAt: string;
  /** Storage key prefix holding this run's files. */
  prefix: string;
  rows: number;
  /** One part file per 10 000 rows; empty when nothing changed. */
  files: ExportPushFile[];
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});

export class ExportsClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** Every dataset with its columns, for creating the warehouse tables. */
  async datasets(options?: Signal): Promise<ExportDatasetInfo[]> {
    const res = await this.http.get<{ data: ExportDatasetInfo[] }>('exports', sig(options));
    return res.data;
  }

  /** One page of a dataset as raw NDJSON (default) or CSV text. */
  async page(
    dataset: ExportDataset,
    query: ExportQuery & { format?: ExportFormat } = {},
    options?: Signal,
  ): Promise<ExportPage> {
    const res = await this.http.raw({
      method: 'GET',
      path: `exports/${encodeURIComponent(dataset)}`,
      query: {
        format: query.format,
        since: query.since instanceof Date ? query.since.toISOString() : query.since,
        cursor: query.cursor,
        limit: query.limit,
      },
      headers: { accept: query.format === 'csv' ? 'text/csv' : 'application/x-ndjson' },
      ...sig(options),
    });
    return { body: await res.text(), nextCursor: res.headers.get('x-next-cursor') || null };
  }

  /** Every row of a dataset, following the cursor page by page. */
  async *rows(dataset: ExportDataset, query: ExportQuery = {}, options?: Signal): AsyncGenerator<ExportRow> {
    let cursor = query.cursor;
    do {
      const page = await this.page(dataset, { ...query, ...(cursor ? { cursor } : {}), format: 'ndjson' }, options);
      for (const line of page.body.split('\n')) {
        if (line) yield JSON.parse(line) as ExportRow;
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }

  /**
   * Write every changed row into the engine's storage (its S3 / R2 / MinIO
   * bucket) as part files for a warehouse to load by prefix. Not retried: each
   * call is a new run.
   */
  push(
    dataset: ExportDataset,
    input: { since?: string | Date; format?: ExportPushFormat } = {},
    options?: Signal,
  ): Promise<ExportPush> {
    return this.http.post<ExportPush>(
      `exports/${encodeURIComponent(dataset)}/push`,
      { format: input.format, since: input.since instanceof Date ? input.since.toISOString() : input.since },
      { retries: 0, ...sig(options) },
    );
  }
}
