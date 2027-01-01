// The configuration keys Jig 0.51.2, the last bash Jig and the rollback baseline, never knew. Its `config` prints the keys it knows, so
// every comparison with it takes these out of what this code prints. A key added to core/config/registry.ts is added here, once.

export const KEYS_AFTER_BASELINE: readonly string[] = ["housekeeping.extract_ttl", "autopilot.runner", "monitor.steps", "verify.test_files_skip_wait"];
