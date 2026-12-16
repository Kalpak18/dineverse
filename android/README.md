# DineVerse Play Store apps

Three Android apps (Trusted Web Activities) that open the live web apps full
screen, with notifications and Bluetooth printing working as in Chrome:

| App | Package | Opens |
|---|---|---|
| DineVerse | `com.dineverse.customer` | https://www.dine-verse.com/explore |
| DineVerse Business | `com.dineverse.business` | https://business.dine-verse.com/owner |
| DineVerse Rider | `com.dineverse.rider` | https://rider.dine-verse.com/rider/jobs |

Web changes go live in the apps at once — rebuild only to change the app
itself (name, icon, version for a new store upload).

## Build (macOS)

Needs JDK 17 (`brew install openjdk@17`), Android command-line tools
(`brew install --cask android-commandlinetools`, SDK packages
`platforms;android-36`, `build-tools;36.1.0`, `platform-tools`) and
`npm i @bubblewrap/cli` in `~/dineverse-android/tools`.

1. `node make-projects.js` — generates `~/dineverse-android/{customer,business,rider}`
   from the live web manifests.
2. `./build.sh customer` (or `business`, `rider`) — writes `app-release-bundle.aab`
   (upload this to Play Console) and `app-release-signed.apk` (for testing).

The upload key lives in `~/dineverse-android/keys/` — **never commit it; back
it up**. Raise `appVersionCode` in `make-projects.js` for every new upload.

## Full-screen verification

`frontend/public/.well-known/assetlinks.json` lists the three packages with the
upload key's SHA-256. After the first upload, copy Play Console →
*Test and release → App integrity → App signing key certificate → SHA-256*
into that file too, or the store-installed apps show a browser bar.
