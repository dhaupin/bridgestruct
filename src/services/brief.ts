/**
 * The brief a delegated task is written as.
 *
 * A child conversation starts with no history from the caller, so a task that
 * says "fix the failing test" is unanswerable: which test, in which repo, and
 * what counts as done. `buildBrief` takes the fields that answer those, and
 * every one of them is required to be present in the output, so a caller cannot
 * quietly leave one out.
 */
import type { BriefFields } from '../types.ts';
import { UsageError } from '../types.ts';

const NO_HISTORY =
  'You are a fresh conversation with no history from the conversation that delegated this task. Everything you need is in this brief.';

const DEFAULT_REPORT =
  'When you are done, reply with a short summary: what you changed, what you verified, and anything still open. Do not stop to ask questions: make the smallest reasonable choice, and say what you chose.';

function section(title: string, body: string): string {
  return `${title}\n${body}`;
}

function bullets(items: readonly string[]): string {
  return items.map((item) => `- ${item.trim()}`).join('\n');
}

/**
 * Build a self-contained brief: the goal, the constraints, the paths that
 * matter, and how the child should report back.
 */
export function buildBrief(fields: BriefFields): string {
  const goal = fields.goal.trim();
  if (!goal) {
    throw new UsageError('a delegated task needs a goal: it is the only thing the child is sure to read');
  }

  const parts: string[] = [NO_HISTORY, section('Goal', goal)];

  const context = fields.context?.trim();
  if (context) parts.push(section('Context', context));

  const constraints = (fields.constraints ?? []).map((item) => item.trim()).filter(Boolean);
  if (constraints.length > 0) parts.push(section('Constraints', bullets(constraints)));

  const paths = (fields.paths ?? []).map((item) => item.trim()).filter(Boolean);
  if (paths.length > 0) parts.push(section('Where to look', bullets(paths)));

  parts.push(section('How to report back', fields.report?.trim() || DEFAULT_REPORT));

  return parts.join('\n\n');
}
