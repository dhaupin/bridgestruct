export { createOpenHandsBridge, OPENHANDS_NAME, runningFromStatus } from './adapters/openhands.ts';
export { createFreebuffBridge, FREEBUFF_NAME } from './adapters/freebuff.ts';
export { createVantBridge, VANT_NAME } from './adapters/vant.ts';
export { createKiloCloudBridge, KILO_CLOUD_NAME } from './adapters/kilo-cloud.ts';
export { configuredBridges, getBridge, isBridgeConfigured, listBridgeNames } from './registry.ts';
export { configFilePath, envVarFor, lookupKey } from './keys.ts';
export type { KeyLookupOptions, KeyResult } from './keys.ts';
export { REDACTED, redactError, redactString } from './redact.ts';
export { defaultContext, defaultWarn } from './context.ts';
export {
  BridgeError,
  MissingKeyError,
  NotFoundError,
  UnsupportedError,
  UsageError,
} from './types.ts';
export type {
  AdapterContext,
  Bridge,
  BridgeCapabilities,
  BridgeFactory,
  BridgeMessage,
  ConversationRead,
  ConversationState,
  ConversationSummary,
  ListOptions,
  MessageKind,
  ReadOptions,
  SendResult,
  StartInput,
  StartedConversation,
} from './types.ts';
