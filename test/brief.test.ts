/**
 * The brief rule: a child has none of the caller's history, so the brief says
 * everything. An empty goal is refused rather than sent.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBrief } from '../src/services/brief.ts';
import { UsageError } from '../src/types.ts';

test('a brief names the goal, the constraints, the paths and the way back', () => {
  const brief = buildBrief({
    goal: 'Make the site gate pass again',
    context: 'The docs nav gate fails after the adapters page landed.',
    constraints: ['Do not change the package version', '  '],
    paths: ['docs/adapters.md', 'scripts/site-check.mjs'],
    report: 'Reply with the failing gate name and the fix.',
  });

  assert.match(brief, /no history from the conversation that delegated this task/);
  assert.match(brief, /Goal\nMake the site gate pass again/);
  assert.match(brief, /Context\nThe docs nav gate fails/);
  assert.match(brief, /Constraints\n- Do not change the package version/);
  assert.match(brief, /Where to look\n- docs\/adapters\.md\n- scripts\/site-check\.mjs/);
  assert.match(brief, /How to report back\nReply with the failing gate name/);
});

test('the default report asks for a summary and forbids a question', () => {
  const brief = buildBrief({ goal: 'Something' });
  assert.match(brief, /reply with a short summary/i);
  assert.match(brief, /Do not stop to ask questions/);
});

test('empty sections are left out instead of left blank', () => {
  const brief = buildBrief({ goal: 'Something', constraints: [], paths: [], context: '   ' });
  assert.doesNotMatch(brief, /Constraints/);
  assert.doesNotMatch(brief, /Where to look/);
  assert.doesNotMatch(brief, /Context/);
  assert.match(brief, /Goal\nSomething/);
});

test('a blank goal is refused', () => {
  assert.throws(() => buildBrief({ goal: '  ' }), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /needs a goal/);
    return true;
  });
});

test('the same fields produce the same brief, so a fallback sends the same task', () => {
  const fields = { goal: 'Fix it', paths: ['src/a.ts'] };
  assert.equal(buildBrief(fields), buildBrief(fields));
});
