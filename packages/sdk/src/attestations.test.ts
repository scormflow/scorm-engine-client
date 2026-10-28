import { describe, expect, it, vi } from 'vitest';

import type { components } from '@scormflow/types';

import { AttestationsClient, type Attestation } from './attestations.js';
import { ScormClient } from './client.js';
import { ScormHttpError } from './errors.js';
import type { FetchLike } from './http/http-client.js';
import type { WebhookEventType } from './webhooks.js';

const BASE = 'https://engine.test/api/v1';

const ATTESTATION: Attestation = {
  id: 'att_sig_1',
  status: 'valid',
  attemptId: 'att_1',
  courseId: 'course_1',
  courseVersionId: 'ver_2',
  learnerId: 'learner-1',
  statement: 'I have read and understood the Code of Conduct.',
  signature: 'Ada Lovelace',
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0',
  attestedAt: '2026-10-28T09:30:00.000Z',
  revokedAt: null,
  revokedReason: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function setup(
  respond: (url: string, init: RequestInit) => Response,
  auth: { apiKey: string } | { token: string } = { apiKey: 'sk_test' },
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url), init ?? {});
  });
  const client = new AttestationsClient({ baseUrl: BASE, ...auth, fetch, retries: 0 });
  return { client, calls };
}

describe('AttestationsClient', () => {
  it('lists with filters and reads one', async () => {
    const { client, calls } = setup((url) =>
      url.includes('/attestations/att_sig_1')
        ? jsonResponse(ATTESTATION)
        : jsonResponse({ data: [ATTESTATION], pagination: { nextCursor: null, hasMore: false } }),
    );
    const page = await client.list({ courseId: 'course_1', status: 'valid', limit: 10 });
    expect(page.data).toEqual([ATTESTATION]);
    expect(calls[0]!.url).toBe(`${BASE}/attestations?courseId=course_1&status=valid&limit=10`);

    expect(await client.get('att_sig_1')).toEqual(ATTESTATION);
  });

  it('signs and reports whether it was new', async () => {
    let status = 201;
    const { client, calls } = setup(() => jsonResponse(ATTESTATION, status));
    const input = { statement: ATTESTATION.statement, signature: 'Ada Lovelace' };
    expect(await client.attest('att_1', input)).toEqual({ attestation: ATTESTATION, created: true });
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.url).toBe(`${BASE}/attempts/att_1/attestation`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual(input);

    status = 200;
    expect((await client.attest('att_1', input)).created).toBe(false);
  });

  it('surfaces ineligible attempts and invalid input as HTTP errors', async () => {
    const notEligible = setup(() =>
      jsonResponse({ code: 'attempt_not_eligible', message: 'An attestation needs a completed attempt' }, 409),
    );
    await expect(
      notEligible.client.attest('att_1', { statement: 'x', signature: 'y' }),
    ).rejects.toMatchObject({ status: 409, code: 'attempt_not_eligible' });

    const invalid = setup(() => jsonResponse({ code: 'invalid_request', message: 'signature must be…' }, 400));
    await expect(invalid.client.attest('att_1', { statement: 'x', signature: '' })).rejects.toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
  });

  it('signs with the attempt token from a learner-facing page', async () => {
    const { client, calls } = setup(() => jsonResponse(ATTESTATION, 201), { token: 'jwt.x.y' });
    await client.attest('att_1', { statement: 'x', signature: 'y' });
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer jwt.x.y');
    expect(headers['X-API-Key']).toBeUndefined();
  });

  it("reads an attempt's attestation, resolving null before it is signed", async () => {
    let signed = false;
    const { client, calls } = setup(() =>
      signed
        ? jsonResponse(ATTESTATION)
        : jsonResponse({ code: 'attestation_not_found', message: 'Attestation not found' }, 404),
    );
    expect(await client.forAttempt('att 1')).toBeNull();
    expect(calls[0]!.url).toBe(`${BASE}/attempts/att%201/attestation`);
    signed = true;
    expect(await client.forAttempt('att_1')).toEqual(ATTESTATION);

    const other = setup(() => jsonResponse({ code: 'attempt_not_found', message: 'nope' }, 404));
    await expect(other.client.forAttempt('att_1')).rejects.toBeInstanceOf(ScormHttpError);
  });

  it('revokes with an optional reason', async () => {
    const { client, calls } = setup(() => jsonResponse({ ...ATTESTATION, status: 'revoked' }));
    await client.revoke('att_sig_1', 'Signed on their behalf');
    expect(calls[0]!.url).toBe(`${BASE}/attestations/att_sig_1/revoke`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ reason: 'Signed on their behalf' });
    await client.revoke('att_sig_1');
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({});
  });

  it('matches the engine contract', () => {
    const attestation: components['schemas']['Attestation'] = ATTESTATION;
    const back: Attestation = attestation;
    const events: Array<components['schemas']['WebhookEventType']> = ['attestation.recorded', 'attestation.revoked'];
    const sdkEvents: WebhookEventType[] = events;
    expect(back.id).toBe('att_sig_1');
    expect(sdkEvents).toHaveLength(2);
  });

  it('is exposed on the ScormClient facade, sharing its HttpClient', () => {
    const client = new ScormClient({ baseUrl: BASE, apiKey: 'sk_test' });
    expect(client.attestations).toBeInstanceOf(AttestationsClient);
    expect(client.attestations.http).toBe(client.http);
  });
});
