# Phase 08A Android dependency risk

The production lockfile audit (`npm audit --omit=dev --package-lock-only`) changes from 21 findings (2 critical, 10 high, 9 moderate) at `7fa0b34` to 8 (0 critical, 4 high, 4 moderate). The four high entries are `decode-uri-component`, `query-string`, `expo-router` (one dependency chain), and `image-size` (Metro build tooling). The four moderate entries are `@expo/fingerprint`, `expo`, `minimatch`, and `terser` in Expo/tooling paths. A plain audit in a development checkout also counts installed development tooling and is not the stable production lockfile comparison.

Pinned transitive patches: cross-spawn 7.1.2, shell-quote 1.12.0, node-forge 1.4.5, WebSocket 7.5.15 for Metro/React Native tooling, WebSocket 8.23.2 for Expo CLI, and browserslist 4.28.7. WebSocket major versions remain separate. Seven direct Expo packages were updated to the SDK 57 versions recommended by Expo Doctor; no SDK 58 package was introduced.

## Remaining blocker

Expo Router 57.0.32 still requires `query-string@^7.1.3`, which imports `decode-uri-component` as a CommonJS function. `decode-uri-component@0.5.1` fixes the reported malformed-input denial of service issues but is ESM-only. A direct override fails with `decodeComponent is not a function`. A local CommonJS adaptation parsed test inputs but npm could not resolve it as a valid transitive dependency during installation, so it was removed. Current Router parsing handles ordinary and small malformed inputs in the targeted test; that does not establish resistance to the advisory's large malicious inputs. Deep links make this path reachable in the Android app.

`image-size@1.2.1` is used by Metro during bundling. The first patched release is 2.0.3, a major version outside Metro's `^1.0.2` dependency range. This is a build-time risk, not a direct Android runtime parser. No incompatible override was applied.

Release recommendation: **NO-GO** for the internal-testing AAB until the reachable decoder chain has a compatible remediation or explicit risk acceptance. A separate review should decide whether the Metro image-size build-tool risk is acceptable or needs an upstream-compatible fix. Clean install, Expo compatibility, Expo Doctor, Android export, and application regressions should be rerun after any follow-up fix. No AAB or OTA update was produced.
