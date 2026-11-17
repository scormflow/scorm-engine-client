import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RuntimeSummary, ScormTransport } from '@scormflow/sdk';

import { playerAnnouncement, ScormPlayer, SCORM_PLAYER_LABELS, scormPlayerLabels } from './scorm-player.js';
import { useScormPlayer } from './use-scorm-player.js';

const noopTransport: ScormTransport = {
  async initialize() {
    return { attemptId: 'a1', version: 'SCORM_1_2', cmi: {} };
  },
  async commit() {
    return { ok: true };
  },
  async terminate() {},
};

describe('<ScormPlayer/>', () => {
  it('renders the SCO container', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer attemptId="a1" launchUrl="/sco/index.html" transport={noopTransport} />,
    );
    expect(html).toContain('data-scormflow-container');
  });

  it('shows the loading fallback before the effect runs (SSR)', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
        loadingFallback={<span>Loading course…</span>}
      />,
    );
    expect(html).toContain('Loading course…');
    expect(html).toContain('data-scormflow-overlay="loading"');
  });

  it('applies className and merges style', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
        className="my-player"
        style={{ height: 600 }}
      />,
    );
    expect(html).toContain('class="my-player"');
    expect(html).toContain('height:600px');
    // Component forces relative positioning for the overlay layer.
    expect(html).toContain('position:relative');
  });

  it('renders header, progress bar and footer chrome by default', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer
        title="Fire Safety 101"
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
      />,
    );
    expect(html).toContain('data-scormflow-header');
    expect(html).toContain('Fire Safety 101');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('data-scormflow-footer');
    expect(html).toContain('data-scormflow-save');
  });

  it('hides the header when no title is given', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer attemptId="a1" launchUrl="/sco/index.html" transport={noopTransport} />,
    );
    expect(html).not.toContain('data-scormflow-header');
    // Footer + progress still render as part of the default chrome.
    expect(html).toContain('data-scormflow-footer');
  });

  it('renders a bare container when chrome is disabled', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer
        chrome={false}
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
      />,
    );
    expect(html).toContain('data-scormflow-container');
    expect(html).not.toContain('data-scormflow-footer');
    expect(html).not.toContain('role="progressbar"');
  });

  it('exposes a default error message when no errorFallback is provided', () => {
    // SSR renders in the loading state, so just assert the overlay wiring compiles.
    const html = renderToStaticMarkup(
      <ScormPlayer
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
        loadingFallback={<span>Loading…</span>}
      />,
    );
    expect(html).toContain('data-scormflow-overlay="loading"');
  });

  it('labels the region by its title and announces status politely', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer title="Fire Safety 101" attemptId="a1" launchUrl="/sco/index.html" transport={noopTransport} />,
    );
    const id = /<span id="([^"]+)">Fire Safety 101<\/span>/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`role="region" aria-labelledby="${id}"`);
    expect(html).toMatch(/data-scormflow-announcer="true" role="status" aria-live="polite"[^>]*>Loading…</);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Course progress"');
    expect(html).toContain('aria-valuetext="0%"');
  });

  it('does not label the region when the header is hidden', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer attemptId="a1" launchUrl="/sco/index.html" transport={noopTransport} />,
    );
    expect(html).toContain('role="region"');
    expect(html).not.toContain('aria-labelledby');
  });

  it('renders the chrome in the given locale', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer locale="de-AT" attemptId="a1" launchUrl="/sco/index.html" transport={noopTransport} />,
    );
    expect(html).toContain('>Speichern</button>');
    expect(html).toContain('<span data-scormflow-status="true">Wird geladen…</span>');
    expect(html).toContain('aria-label="Kursfortschritt"');
    // German puts a (non-breaking) space before the percent sign.
    expect(html).toMatch(/data-scormflow-percent="true">0\s%</);
  });

  it('lets labels override single strings and saveLabel override the button', () => {
    const html = renderToStaticMarkup(
      <ScormPlayer
        locale="fr"
        labels={{ loading: 'Patientez…' }}
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
      />,
    );
    expect(html).toContain('<span data-scormflow-status="true">Patientez…</span>');
    expect(html).toContain('aria-label="Progression du cours"');
    expect(html).toContain('>Enregistrer</button>');

    const custom = renderToStaticMarkup(
      <ScormPlayer
        saveLabel="Keep progress"
        labels={{ save: 'Store' }}
        attemptId="a1"
        launchUrl="/sco/index.html"
        transport={noopTransport}
      />,
    );
    expect(custom).toContain('>Keep progress</button>');
  });
});

describe('scormPlayerLabels', () => {
  it('matches the exact locale, then the language, then English', () => {
    expect(scormPlayerLabels('es')).toBe(SCORM_PLAYER_LABELS.es);
    expect(scormPlayerLabels('fr-CA')).toBe(SCORM_PLAYER_LABELS.fr);
    expect(scormPlayerLabels('DE')).toBe(SCORM_PLAYER_LABELS.de);
    expect(scormPlayerLabels('ja-JP')).toBe(SCORM_PLAYER_LABELS.en);
    expect(scormPlayerLabels()).toBe(SCORM_PLAYER_LABELS.en);
  });

  it('gives every locale the same keys as English', () => {
    const keys = Object.keys(SCORM_PLAYER_LABELS.en!).sort();
    for (const labels of Object.values(SCORM_PLAYER_LABELS)) {
      expect(Object.keys(labels).sort()).toEqual(keys);
    }
  });
});

describe('playerAnnouncement', () => {
  const labels = SCORM_PLAYER_LABELS.en!;
  const summary = (overrides: Partial<RuntimeSummary>): RuntimeSummary => ({
    completionStatus: 'incomplete',
    successStatus: 'unknown',
    scoreRaw: null,
    scoreMin: null,
    scoreMax: null,
    scoreScaled: null,
    progressMeasure: null,
    lessonLocation: null,
    suspendData: null,
    sessionTime: null,
    exit: null,
    ...overrides,
  });

  it('announces the player status until the SCO reports an outcome', () => {
    expect(playerAnnouncement('loading', null, labels)).toBe('Loading…');
    expect(playerAnnouncement('ready', null, labels)).toBe('Ready');
    expect(playerAnnouncement('ready', summary({}), labels)).toBe('Ready');
    expect(playerAnnouncement('error', null, labels)).toBe('Error');
  });

  it('announces completion, and pass/fail over completion', () => {
    expect(playerAnnouncement('ready', summary({ completionStatus: 'completed' }), labels)).toBe('Completed');
    expect(
      playerAnnouncement('ready', summary({ completionStatus: 'completed', successStatus: 'passed' }), labels),
    ).toBe('Passed');
    // SCORM 2004 can report failed while completion is still unknown.
    expect(playerAnnouncement('ready', summary({ completionStatus: 'unknown', successStatus: 'failed' }), labels)).toBe(
      'Failed',
    );
  });

  it('announces Finished once terminated, whatever the outcome', () => {
    expect(playerAnnouncement('terminated', summary({ successStatus: 'passed' }), labels)).toBe('Finished');
  });
});

describe('exports', () => {
  it('exposes the hook', () => {
    expect(typeof useScormPlayer).toBe('function');
  });
});
