---
permalink: adapters/
layout: default
title: Adapters
description: The four adapters that ship, what each one declares, and the four steps to add a fifth.
nav_order: 4
---

# Adapters

An adapter is one file that turns a service's API into the `Bridge` shape. The
rest of the library - the gate, the router, the poller, the CLI - never learns a
service's endpoint names, so a fix in one adapter helps every consumer and a new
service costs one file plus one registry line.

## What ships

| Service | File | Inbound | Delivery | Declares |
| --- | --- | --- | --- | --- |
| `openhands` | `src/adapters/openhands.ts` | `poll` | `midstream` | `list`, `read`, `send`, `start`, `status` |
| `freebuff` | `src/adapters/freebuff.ts` | `none` | `none` | nothing |
| `vant` | `src/adapters/vant.ts` | `none` | `midstream` | `list`, `read`, `send`, `start`, `status` |
| `kilo-cloud` | `src/adapters/kilo-cloud.ts` | `none` | `none` | nothing |

Two of the four are empty slots. They keep the config shape - a name, a key
variable, a row in `services` - and invent no endpoint, because no API contract
has been verified for them. An empty slot declares no capability, so the gate
never releases its key and every method throws `UnsupportedError`.

`implemented` is `false` on those two, which is what `bridgestruct services`
prints as `not implemented yet`.

Vant is implemented but in a different shape from OpenHands: it runs inside the
Vant process, so its sandbox authorises a call rather than a key, a lane is a
conversation, and it launches a child through Vant's own attenuated
`agents.spawn`. The three pages [Vant lanes]({{ '/vant-lane/' | relative_url }}),
[travellers]({{ '/traveller/' | relative_url }}) and
[Vant integration]({{ '/vant-integration/' | relative_url }}) describe it.

## The two flags that decide behaviour

`capabilities` says which methods the adapter can answer at all:

```typescript
export interface BridgeCapabilities {
  readonly list: boolean;
  readonly read: boolean;
  readonly send: boolean;
  readonly start: boolean;
  readonly status: boolean;
}
```

`delivery` says what the service does with a message that arrives while a turn
is running:

| `delivery` | Meaning |
| --- | --- |
| `midstream` | The service takes a message into the running turn. `whenBusy: 'inject'` is honoured. |
| `queued` | The service holds a message until the turn ends. `inject` is refused. |
| `none` | No verified delivery contract. Every `whenBusy` other than the default is refused. |

The declaration is a promise the adapter keeps with `src/services/delivery.ts`,
not a comment. `assertInjectable(service, mode)` throws `CapabilityError` before
any request when the caller asked for an injection the service cannot make, and
the message names the alternative:

```text
kilo-cloud cannot inject into a running turn: it has no verified delivery
contract. Use whenBusy: 'queue' (the default), which waits for the turn to end.
```

## Adding a fifth

1. **Write the adapter.** Create `src/adapters/<name>.ts` and export one factory
   `(ctx: AdapterContext) => Bridge`. It translates payloads and calls a
   connector. It opens no socket, reads no file and owns no timer: `ctx.fetch`,
   `ctx.store`, `ctx.clock` and `ctx.gate` are all injected, which is what makes
   a test a function call.
2. **Register it.** Add the import and one entry to `REGISTRY` in
   `src/registry.ts`. The CLI, `configuredBridges()` and the router pick it up
   with no other change.
3. **Declare honestly.** Set `capabilities` to what you implemented and
   `delivery` to what you verified. Declaring `send: true` with no contract
   behind it is the one mistake this shape is built to prevent.
4. **Test it against a mocked transport.** `test/helpers.ts` has `mockFetch`;
   real keys are never needed. `test/openhands.test.ts` is the model.

If the service has its own endpoints, put them in `src/connectors/<name>.ts` so
the adapter stays pure translation. The HTTP client
(`src/connectors/http.ts`) is the only module that reaches the network: it
checks the host against `BRIDGESTRUCT_ALLOWED_HOSTS`, refuses a private address
unless asked, retries a GET and never a POST, and reports a 429 as
`RateLimitError` with the wait the service named.

## The skeleton

```typescript
import type { AdapterContext, Bridge, BridgeCapabilities } from '../types.ts';
import { UnsupportedError } from '../types.ts';

const NAME = 'example';
const CAPABILITIES: BridgeCapabilities = {
  list: false,
  read: false,
  send: false,
  start: false,
  status: false,
};

export function createExampleBridge(ctx: AdapterContext): Bridge {
  const refuse = (): never => {
    throw new UnsupportedError(`${NAME} has no verified API contract yet`);
  };
  return {
    name: NAME,
    implemented: false,
    capabilities: CAPABILITIES,
    inbound: 'none',
    delivery: 'none',
    list: async () => refuse(),
    read: async () => refuse(),
    send: async () => refuse(),
    start: async () => refuse(),
    status: async () => refuse(),
    subscribe: async () => refuse(),
  };
}
```

`createUnimplementedBridge({ name, note }, ctx)` does exactly this, so a slot can
be declared in one line before anyone knows the endpoint:

```typescript
export const createExampleBridge = (ctx: AdapterContext): Bridge =>
  createUnimplementedBridge({ name: 'example', note: 'No public API yet.' }, ctx);
```
