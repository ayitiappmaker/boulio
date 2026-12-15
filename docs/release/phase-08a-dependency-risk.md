# Phase 08A Android dependency risk

The production lockfile audit (`npm audit --omit=dev --package-lock-only`) changes from 21 findings (2 critical, 10 high, 9 moderate) at `7fa0b34` to 17 (0 critical, 8 high, 9 moderate). A plain audit in the development checkout includes installed tooling paths and reports different counts; use the lockfile-only form for a stable production comparison.

Pinned transitive patches: cross-spawn 7.1.2, shell-quote 1.12.0, node-forge 1.4.5, WebSocket 7.5.15 for Metro/React Native tooling, and WebSocket 8.23.2 for Expo CLI. The WebSocket major versions remain separate. No Expo SDK 58 packages were introduced.

The remaining high findings are `decode-uri-component` and its parent `query-string`/`expo-router`, plus `@expo/cli`, `@xmldom/xmldom`, `browserslist`, `image-size`, and `zod`. The URI decoder is reachable through Expo Router query-string parsing for navigation paths, including inbound deep links. `query-string@7.1.3` requires `decode-uri-component@^0.2.2`; the first non-advisory version, 0.5.1, is ESM-only, whereas this query-string line loads it through CommonJS. A forced override could break navigation and is not included. The other named findings are in Expo build, configuration, or development tooling dependency paths; they still require separate compatible remediation review, especially where packaging may execute them. Moderate findings remain in Expo tooling and transitive packages.

`npx expo install --check` and Expo Doctor flag seven existing SDK 57 patch mismatches: `@expo/ui`, `expo`, `expo-constants`, `expo-glass-effect`, `expo-linking`, `expo-router`, and `expo-splash-screen`. This change does not alter those direct packages. Expo Doctor passed 20 of 21 checks. Android JavaScript export and the existing startup, analytics, and payment-access tests passed. No AAB or OTA update was produced.

Release recommendation: **NO-GO** for the internal-testing AAB until the URI decoder path has a compatible fix or a reviewed risk acceptance, and the SDK 57 patch-version mismatch is resolved or explicitly accepted. Re-run the production lockfile audit and Android export after any follow-up change.
