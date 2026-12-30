/**
 * One router pass in its own process, against the file-backed fake service.
 * `test/durable.test.ts` runs this twice to prove a parked message outlives the
 * process that parked it.
 */
import { createFileCursorStore } from '../../src/services/cursor-store.ts';
import { createFileQueue } from '../../src/services/queue-store.ts';
import { createRouter } from '../../src/services/router.ts';
import { createFakeBridge } from './fake-service.ts';

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key as string, rest.join('=')];
  }),
);

const messagesFile = args.get('messages') as string;
const stateFile = args.get('state') as string;
const queueDir = args.get('queue') as string;
const cursorFile = args.get('cursor') as string;

const router = createRouter({
  bridges: {
    source: createFakeBridge({ name: 'source', messagesFile }),
    target: createFakeBridge({ name: 'target', stateFile }),
  },
  store: createFileCursorStore(cursorFile),
  queue: createFileQueue(queueDir),
});

const route = {
  from: { service: 'source', conversationId: 'conv' },
  to: { service: 'target', conversationId: 'conv' },
};

const sent = await router.forwardOnce(route);
process.stdout.write(
  `${JSON.stringify({ sent: sent.map((message) => message.text), pending: router.pending(route).length })}\n`,
);
