import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TopicsClient } from '@scormflow/sdk';

import { useTopic, useTopics } from './use-topics.js';

// SSR runs no effects: the hooks are asserted through their initial state.
const neverFetch = async () => {
  throw new Error('not called during SSR');
};
const topics = new TopicsClient({ baseUrl: 'https://engine.test/api/v1', fetch: neverFetch });

function HookProbe() {
  const list = useTopics(topics);
  const tree = useTopic(topics, 'topic_1');
  const idle = useTopic(topics, null);
  return <span>{`${list.loading}|${tree.loading}:${tree.pending}:${tree.actionError === null}|${idle.loading}`}</span>;
}

describe('useTopics / useTopic', () => {
  it('start loading when given a topic and idle otherwise', () => {
    expect(renderToStaticMarkup(<HookProbe />)).toContain('true|true:null:true|false');
  });

  it('resolves actions to null / false without a topic instead of calling the engine', async () => {
    let actions: ReturnType<typeof useTopic> | undefined;
    function Capture() {
      actions = useTopic(topics, undefined);
      return null;
    }
    renderToStaticMarkup(<Capture />);
    await expect(actions!.addChapter({ title: 'Fire' })).resolves.toBeNull();
    await expect(actions!.removeLesson('lesson_1')).resolves.toBe(false);
  });
});
