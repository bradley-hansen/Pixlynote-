# digitalassetpro avatar flashes then turns into the grey silhouette (5:38 PM ET, Nov 28, 2026)

## Root cause
The public `users/digitalassetpro` doc's `avatar` and `photoURL` are the app's default grey silhouette (`NEUTRAL_BLANK_AVATAR`, a 330-byte SVG), last written at 5:35:31 PM ET. They are not a missing field — they are a placeholder stored as if it were a real photo.

On sign-in the client first forces the baked DAP logo (`DIGITAL_ASSET_PRO_AVATAR`, a 143,394-byte PNG) for @digitalassetpro, so the Welcome-back toast, story bar, header, and nav look correct. Then the `users/{u}` snapshot arrives, and any non-empty `photoURL`/`avatar` overwrites the in-memory photo. The silhouette is non-empty, so all three chrome avatars switch to grey. Other story-bar users (pixel_paws, pixlynote, etc.) keep their own photos because their docs still have real images.

This is not caused by the 5:31 PM worker deploy (that change does not write avatars) or by the 5:05 PM verification patch (updateMask was only `businessVerificationStatus` and `businessVerificationUpdatedAt`). The 5:35:31 PM `lastUpdated` matches `syncAllLikesToFirestore`, which was writing `photoURL`/`avatar: state.currentUser.avatar` on every likes/saves sync. Account Center `accountCenters/digitalassetpro` still had the real 143,394-byte DAP PNG at ~4:57 PM; a 5:40:09 PM session sync overwrote that copy with the silhouette too.

@digitalassetpro is the only account whose stored photo is the silhouette. Showcase accounts and @pixlynote are fine. Signed-out viewers of the digitalassetpro profile also see the silhouette, because `applyViewedProfileDoc` treated any non-empty photoURL as real.

## Fix (prepared, not shipped — needs Go)
1. Data write: restore `users/digitalassetpro` `avatar` and `photoURL` (and the Account Center entry) to the baked DAP logo, which is identical to the 143,394-byte PNG recovered from the 4:57 PM Account Center read. Dry-run: `tools/avatar-restore/restore-digitalassetpro-avatar.js` (no `--apply` until Go).
2. Client: do not apply or persist `NEUTRAL_BLANK_AVATAR`; remove avatar from the likes sync payload; keep a usable in-memory photo when the cloud doc only has the placeholder; signed-out profile falls back to the DAP logo for this account.
