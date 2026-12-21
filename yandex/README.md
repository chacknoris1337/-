# VoxelCraft для Яндекс Игр

Standalone ZIP package; multiplayer UI/client and WebSocket room layer are excluded. Existing worlds, crafting, Adventure content, IndexedDB saves, textures, and single-player gameplay stay intact.

## Package contents and build

- `index.html` — standalone single-player client with Yandex Games SDK v2.
- `yandex-bridge.js` — SDK readiness, gameplay lifecycle, and cloud save integration.
- `textures/incoming/` — bundled texture pack.
- `yandex-games.zip` is generated at repository root.

Rebuild from the repository root with `node scripts/build-yandex.js`. Requires Node.js and the system `zip` command.

## SDK / saves

On startup the bridge initializes `YaGames`, calls `LoadingAPI.ready()`, attempts player authorization for cloud save access, then restores a compressed world snapshot to the local IndexedDB world list. Local IndexedDB save remains the fallback if consent/SDK/cloud storage is unavailable. Snapshots sync on game save, periodically, and when the page is hidden; payloads over the conservative 180 KB Player data budget remain local-only. Yandex account authorization is requested by `getPlayer({scopes:true})` so cloud data can follow the account across devices. Never treat cloud sync as guaranteed until it is verified in the Yandex Games test environment for the target account.

## Release checklist

1. Create a game in the Yandex Games developer console; set the game to **Portrait/Landscape** according to the final listing, upload this ZIP, and use the platform-generated HTTPS test URL.
2. Verify the SDK loads from Yandex, `LoadingAPI.ready()` dismisses the loading screen, and gameplay starts/stops when the page is backgrounded.
3. Test first launch, guest play with authorization declined, cloud authorization, save/refresh/restore, offline/local save behavior, large worlds over the cloud quota, mobile touch controls, and browser back/pause.
4. Check the game in the Yandex Games testing/debugger and validate the listing, icon, screenshots, age rating, controls, privacy/data disclosures, and localization in the developer console.
5. Confirm every external resource is allowed by platform policy and actually loads in the embedded game frame. This package retains the existing Three.js jsDelivr CDN dependency; for a fully self-contained/offline package, bundle that approved dependency locally before release.
6. This ZIP is a technical build, not a certification claim. SDK policy, monetization placement, platform review, and final publishing still need to be completed in the developer console.
