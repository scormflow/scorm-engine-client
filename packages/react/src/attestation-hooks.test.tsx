import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AttestationsClient } from '@scormflow/sdk';

import { useAttestation, useAttestations } from './use-attestations.js';

// SSR does not run effects, so this asserts the hooks' initial (pre-fetch) state
// and that they render without throwing. The fake client is never called.
const fakeAttestations = {} as AttestationsClient;

function LearnerView({ attemptId }: { attemptId: string | null }) {
  const { loading, data } = useAttestation(fakeAttestations, attemptId);
  return <span>{loading ? 'loading' : data ? 'signed' : 'idle'}</span>;
}

function AdminView() {
  const { loading } = useAttestations(fakeAttestations, { courseId: 'course_1', status: 'valid' });
  return <span>{loading ? 'loading' : 'loaded'}</span>;
}

describe('attestation hooks', () => {
  it('starts loading for an attempt and for the list', () => {
    expect(renderToStaticMarkup(<LearnerView attemptId="att_1" />)).toContain('loading');
    expect(renderToStaticMarkup(<AdminView />)).toContain('loading');
  });

  it('stays idle without an attempt id', () => {
    expect(renderToStaticMarkup(<LearnerView attemptId={null} />)).toContain('idle');
  });
});
