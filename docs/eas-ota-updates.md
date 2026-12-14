# Boulio EAS Update operations

The `preview` and standalone `apk` build profiles use the `beta` channel. The
`production` profile uses the `production` channel. The development-client
profile retains its existing behavior. Both beta build profiles and production
use the existing EAS `production` environment for public API, Stripe, and
PostHog values. Builds include an embedded bundle;
`expo-updates` checks on launch, downloads compatible updates, and normally
applies them on the next app start. There is no forced restart.

The update URL and Expo project ID point to the existing `@josmorea/boulio`
project used for the standalone APK. Check `eas project:info` before building
or publishing. Do not create a second project or commit environment values.

## Publish

From the reviewed commit, first compare the Android fingerprint with the
installed beta build:

```sh
eas fingerprint:compare --build-id <BETA_BUILD_ID> --environment production
```

If it differs, investigate the native change and make a new APK instead of
publishing an OTA update for that build. With a matching fingerprint, publish
to beta using the existing production EAS environment (which contains the
public API, Stripe publishable, and PostHog configuration):

```sh
eas update --channel beta --environment production --message "<reviewed change>"
```

Verify the resulting update ID, Android runtime version, channel, and behavior
on a beta device. After separate production approval, publish the same reviewed
source revision to the isolated production channel:

```sh
eas update --channel production --environment production --message "<approved change>"
```

The channel is fixed in each installed binary. An update must match both its
channel and fingerprint runtime. Never publish with local `.env` values in
place of `--environment production`; EAS Update needs the same public build
configuration. No server-side credentials belong in `EXPO_PUBLIC_*` values.

## Roll back

Use `eas update:rollback` and select the affected branch/channel and either
the last known good update or the bundle embedded in the build. Confirm the
selected Android runtime and channel before completing the rollback. Test a
fresh launch on a beta device; downloaded changes are normally applied on the
next start. A subsequent approved publish supersedes the rollback.

## When an APK is required

Build a new binary for SDK or native dependency changes, native plugin or
permission changes, icon/splash changes, or any change that alters the
fingerprint. The APKs built before `expo-updates` was installed cannot receive
OTA updates. The fingerprint policy is more conservative than an app-version
policy and may require a new build after changes that affect native inputs.

Expo documents the fingerprint policy as experimental. Keep build and update
tooling and environment selection consistent, and compare fingerprints before
publication. A release build is still needed to validate end-to-end delivery.
