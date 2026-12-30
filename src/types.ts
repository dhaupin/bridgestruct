/**
 * The bridge contract. Every adapter turns one service's API into these
 * shapes, so a consumer writes one loop and talks to every service.
 */

export interface BridgeCapabilities {
  readonly list: boolean;
  readonly read: boolean;
  readonly send: boolean;
  readonly start: boolean;
  readonly status: boolean;
}

export interface ConversationSummary {
  readonly id: string;
  readonly title?: string;
  readonly status?: string;
  readonly repository?: string;
  readonly branch?: string;
  readonly updatedAt?: string;
}

export type MessageKind = 'message' | 'action' | 'final';

export interface BridgeMessage {
  readonly role: string;
  readonly text: string;
  readonly kind: MessageKind;
}

export interface ConversationState {
  readonly id: string;
  /** `true` = running, `false` = finished, `null` = the service said something else. */
  readonly running: boolean | null;
  /** The raw status string from the service. */
  readonly status: string;
  readonly sandbox?: string;
  readonly title?: string;
  readonly repository?: string;
  readonly branch?: string;
}

export interface ConversationRead {
  readonly id: string;
  readonly state: ConversationState;
  /** Last messages in chronological order (oldest first). A final answer is `kind: 'final'`. */
  readonly messages: readonly BridgeMessage[];
  readonly finalAnswer?: string;
}

export interface ListOptions {
  /** Maximum conversations to return. */
  readonly limit?: number;
}

export interface ReadOptions {
  /** How many recent messages to return. Default 3. */
  readonly limit?: number;
  /** How many events to read from the service. Default and maximum 100. */
  readonly eventLimit?: number;
}

export interface StartInput {
  /** Repository in `owner/name` form. Omit or pass `-` for a conversation without one. */
  readonly repository?: string;
  readonly message: string;
}

export interface StartedConversation {
  readonly id: string;
  readonly state?: ConversationState;
}

export interface SendResult {
  readonly id: string;
  readonly ok: boolean;
}

export interface Bridge {
  readonly name: string;
  readonly implemented: boolean;
  readonly capabilities: BridgeCapabilities;
  list(options?: ListOptions): Promise<ConversationSummary[]>;
  read(id: string, options?: ReadOptions): Promise<ConversationRead>;
  send(id: string, message: string): Promise<SendResult>;
  start(input: StartInput): Promise<StartedConversation>;
  status(id: string): Promise<ConversationState>;
}

/** Context every adapter receives. Tests inject a fake fetch and a fake home. */
export interface AdapterContext {
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
  readonly homedir: string;
  readonly platform: NodeJS.Platform;
  readonly appData?: string;
  readonly configDir?: string;
  readonly warn: (message: string) => void;
  /** Explicit key override for a single-service context (tests, embedding). */
  readonly key?: string;
}

export type BridgeFactory = (context: AdapterContext) => Bridge;

export class BridgeError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(message: string, code: string, status?: number) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
  }
}

export class UsageError extends BridgeError {
  constructor(message: string) {
    super(message, 'usage');
    this.name = 'UsageError';
  }
}

export class MissingKeyError extends BridgeError {
  constructor(message: string) {
    super(message, 'missing_key');
    this.name = 'MissingKeyError';
  }
}

export class UnsupportedError extends BridgeError {
  constructor(message: string) {
    super(message, 'unsupported');
    this.name = 'UnsupportedError';
  }
}

export class NotFoundError extends BridgeError {
  constructor(message: string) {
    super(message, 'not_found');
    this.name = 'NotFoundError';
  }
}
