### Added

- Per-service timing block: `BRIDGESTRUCT_<SERVICE>_POLL_MS`, `_POLL_MAX_MS`, `_HEARTBEAT_MS`, `_IDLE_AFTER_MS`, `_RESUME_TIMEOUT_MS` (180000) and `_RESUME_POLL_MS`, with the shipped globals as the fallback and every default equal to the behaviour that came before.
- `status` reports `idle`, `resumable` and `lastActivityAt`, so a stopped agent with a live sandbox is visible instead of guessed at.
- `send` waits for an idle agent to resume: `resumed` and `waitedMs` on `SendResult`, and a timeout returns `ok: true, resumed: false` because the service accepted the message. A refused POST is still an error.
- `subscribe` reads the state on the heartbeat cadence once the conversation has been quiet for `IDLE_AFTER_MS`, and reports it through `onState`.
- `src/services/resume.ts`: the bounded resume wait, driven by an injected `Clock`.

### Changed

- A timing value that is not a number, or is out of range, is a config error that names the variable; it is no longer silently clamped or ignored.
- The CLI prints `idle: yes, resumable: yes` in the state line, says how long a send waited, and prints each heartbeat's state while `follow` runs.
- The poller takes injected `PollerTimers`, so a test proves that no timer survives `close()`.
