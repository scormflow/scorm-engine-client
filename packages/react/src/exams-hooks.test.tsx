import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExamsClient } from '@scormflow/sdk';

import { useExam, useExamAttempts } from './use-exams.js';

// SSR runs no effects: the hooks are asserted through their initial state.
const neverFetch = async () => {
  throw new Error('not called during SSR');
};
const exams = new ExamsClient({ baseUrl: 'https://engine.test/api/v1', fetch: neverFetch });

function HookProbe() {
  const exam = useExam(exams, 'exam_1');
  const idleExam = useExam(exams, undefined);
  const attempts = useExamAttempts(exams, 'exam_1', 'learner-1');
  const idleAttempts = useExamAttempts(exams, 'exam_1', null);
  return (
    <span>{`${exam.loading}|${idleExam.loading}|${attempts.loading}:${attempts.submitting}|${idleAttempts.loading}`}</span>
  );
}

describe('useExam / useExamAttempts', () => {
  it('start loading when given ids and idle otherwise', () => {
    expect(renderToStaticMarkup(<HookProbe />)).toContain('true|false|true:false|false');
  });

  it('resolves submit to null without a learner instead of calling the engine', async () => {
    let result: ReturnType<typeof useExamAttempts> | undefined;
    function Capture() {
      result = useExamAttempts(exams, 'exam_1', '');
      return null;
    }
    renderToStaticMarkup(<Capture />);
    await expect(result!.submit({ q1: true })).resolves.toBeNull();
  });
});
