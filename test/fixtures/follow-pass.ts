/**
 * One follow pass in its own process: the real poller over a file cursor store,
 * so a second process proves the cursor outlived the first.
 */
import { createFileCursorStore } from '../../src/services/cursor-store.ts';
import { startPoller } from '../../src/services/subscribe.ts';
import { readJson } from './fake-service.ts';
import type { FakeMessage } from './fake-service.ts';

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key as string, rest.join('=')];
  }),
);

const messagesFile = args.get('messages') as string;
const cursorFile = args.get('cursor') as string;
const max = Number(args.get('max') ?? '0');

const delivered: string[] = [];
const controller = new AbortController();

const poller = startPoller({
  storeKey: 'source:conv',
  store: createFileCursorStore(cursorFile),
  intervalMs: 10,
  signal: controller.signal,
  onError: (error) => process.stderr.write(`poll failed: ${error.message}\n`),
  poll: async (cursor) => {
    const all = readJson<FakeMessage[]>(messagesFile, []);
    const start = cursor ? all.findIndex((message) => message.id === cursor) + 1 : 0;
    const page = all.slice(start);
    const last = page.at(-1);
    return {
      messages: page.map((message) => ({
        service: 'source',
        conversationId: 'conv',
        id: message.id,
        role: message.role,
        text: message.text,
        kind: 'message' as const,
        timestamp: '2026-12-30T00:00:00Z',
        raw: message,
      })),
      ...(last ? { cursor: last.id } : {}),
    };
  },
  emit: (message) => {
    delivered.push(message.text);
    if (max > 0 && delivered.length >= max) controller.abort();
  },
});

// Run until the wanted count arrives, or until the settle window closes, so a
// process with nothing new still exits.
await new Promise<void>((resolve) => {
  const deadline = setTimeout(resolve, 400);
  controller.signal.addEventListener(
    'abort',
    () => {
      clearTimeout(deadline);
      resolve();
    },
    { once: true },
  );
});
await poller.close();
process.stdout.write(`${JSON.stringify({ delivered })}\n`);
