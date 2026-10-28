import { describe, expectTypeOf, it } from 'vitest';
import type { components, paths } from './types.js';

// Resolved through the built `@scormflow/types` dist, so this also checks that
// the published declarations come from the regenerated spec.
describe('@scormflow/client/types', () => {
  it('exposes schemas added to the engine spec after the initial generation', () => {
    expectTypeOf<components['schemas']>().toHaveProperty('Certificate');
    expectTypeOf<components['schemas']>().toHaveProperty('CourseVersion');
    expectTypeOf<components['schemas']['CourseVersionDiff']>().not.toBeAny();
    expectTypeOf<components['schemas']['AuditEntry']>().not.toBeAny();
    expectTypeOf<components['schemas']['Attestation']>().not.toBeAny();
  });

  it('exposes recently added engine paths', () => {
    expectTypeOf<paths>().toHaveProperty('/courses/{courseId}/launch-url');
    expectTypeOf<paths>().toHaveProperty('/courses/{courseId}/versions');
    expectTypeOf<paths>().toHaveProperty('/audit-log');
    expectTypeOf<paths>().toHaveProperty('/attempts/{attemptId}/attestation');
  });
});
