'use strict';

/**
 * Placeholder avatar must never replace a real photo (t1246u).
 *  - A users/{u} snapshot (or applyViewedProfileDoc) whose photoURL is the grey
 *    NEUTRAL_BLANK_AVATAR silhouette must not wipe a usable in-memory / baked logo.
 *  - syncAllLikesToFirestore must not write avatar or photoURL (a likes sync
 *    stamped the silhouette onto @digitalassetpro at 5:35:31 PM ET).
 *  - persistPublicUserFields and the Account Center snapshot omit the placeholder
 *    so a merge cannot overwrite a stored photo.
 * Success and failure covered. Mock Firestore only; never touches production.
 */

const { installPixlyMockFirestore, uninstallPixlyMockFirestore } = require('../helpers/mock-firestore');

function covers() {
  return [
    'handler:isUsableAvatar',
    'handler:syncAllLikesToFirestore',
    'handler:applyViewedProfileDoc',
    'handler:persistPublicUserFields',
    'handler:sessionAccountSnapshot'
  ];
}

async function likesPayload(page, avatar) {
  return page.evaluate(async (avatar) => {
    const previous = state.currentUser && state.currentUser.avatar;
    if (avatar !== undefined) state.currentUser.avatar = avatar;
    const captured = [];
    const prevReady = window.firebaseReady;
    const prevFb = window.firebase;
    window.firebaseReady = true;
    window._likesHydratedFromCloud = true;
    window.firebase = {
      db: {},
      doc: function (db, col, id) { return { col, id }; },
      setDoc: async function (ref, payload) { captured.push({ ref, payload }); return true; }
    };
    try {
      if (typeof syncAllLikesToFirestore === 'function') await syncAllLikesToFirestore();
    } finally {
      window.firebaseReady = prevReady;
      window.firebase = prevFb;
      if (state.currentUser) state.currentUser.avatar = previous;
    }
    const payload = captured.length ? captured[captured.length - 1].payload : null;
    return {
      count: captured.length,
      hasAvatar: !!(payload && Object.prototype.hasOwnProperty.call(payload, 'avatar')),
      hasPhotoURL: !!(payload && Object.prototype.hasOwnProperty.call(payload, 'photoURL')),
      avatar: payload && payload.avatar,
      photoURL: payload && payload.photoURL
    };
  }, avatar);
}

module.exports = {
  name: 'Avatar placeholder must not overwrite a real photo',
  accounts: ['pixlynote', 'business'],
  covers: covers(),
  tests: [
    {
      name: 'isUsableAvatar: the grey silhouette and empty strings are not usable; a real PNG is',
      accounts: ['pixlynote'],
      covers: ['handler:isUsableAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(() => ({
          blank: isUsableAvatar(NEUTRAL_BLANK_AVATAR),
          empty: isUsableAvatar(''),
          undef: isUsableAvatar(undefined),
          word: isUsableAvatar('undefined'),
          png: isUsableAvatar(typeof DIGITAL_ASSET_PRO_AVATAR === 'string' ? DIGITAL_ASSET_PRO_AVATAR : 'data:image/png;base64,AAAA'),
          shutterIsUsable: isUsableAvatar(typeof PIXLYNOTE_SHUTTER_ICON === 'string' ? PIXLYNOTE_SHUTTER_ICON : '')
        }));
        a.equal(r.blank, false, 'The grey silhouette is not a usable photo');
        a.equal(r.empty, false, 'An empty string is not a usable photo');
        a.equal(r.undef, false, 'undefined is not a usable photo');
        a.equal(r.word, false, 'The string "undefined" is not a usable photo');
        a.ok(r.png, 'The baked DAP logo (and any real PNG) is usable');
        a.ok(r.shutterIsUsable, 'The official @pixlynote shutter icon is a usable stored photo');
      }
    },
    {
      name: 'Success: a users-doc snapshot with the grey silhouette leaves a usable in-memory avatar in place',
      accounts: ['pixlynote'],
      covers: ['handler:isUsableAvatar', 'handler:applyViewedProfileDoc'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(() => {
          const logo = DIGITAL_ASSET_PRO_AVATAR;
          const blank = NEUTRAL_BLANK_AVATAR;
          state.viewedCreator = { username: 'digitalassetpro', avatar: logo, fullName: 'Digital AssetPro', accountType: 'business' };
          applyViewedProfileDoc('digitalassetpro', {
            photoURL: blank,
            avatar: blank,
            fullName: 'Digital AssetPro',
            accountType: 'business'
          });
          const img = document.getElementById('user-profile-avatar');
          return {
            viewed: state.viewedCreator && state.viewedCreator.avatar,
            keptLogo: state.viewedCreator && state.viewedCreator.avatar === logo,
            imgIsBlank: !!(img && img.src === blank),
            imgIsLogo: !!(img && img.src === logo)
          };
        });
        a.ok(r.keptLogo, 'Viewed profile keeps the DAP logo when the cloud doc only has the silhouette');
        a.ok(r.imgIsLogo && !r.imgIsBlank, 'The profile avatar image shows the DAP logo, not the silhouette');
      }
    },
    {
      name: 'Failure: applying the silhouette as if it were a real photo would show the grey default',
      accounts: ['pixlynote'],
      covers: ['handler:isUsableAvatar'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(() => {
          const logo = DIGITAL_ASSET_PRO_AVATAR;
          const blank = NEUTRAL_BLANK_AVATAR;
          // This is the old, incorrect apply: any non-empty photoURL wins.
          const d = { photoURL: blank, avatar: blank };
          const av = d.photoURL || d.avatar;
          const buggy = (typeof av === 'string' && av) ? av : logo;
          const fixed = (typeof isUsableAvatar === 'function' && isUsableAvatar(av)) ? av : logo;
          return { buggyIsBlank: buggy === blank, fixedIsLogo: fixed === logo };
        });
        a.ok(r.buggyIsBlank, 'The old rule (any non-empty string) would have installed the silhouette');
        a.ok(r.fixedIsLogo, 'The fixed rule keeps the real logo');
      }
    },
    {
      name: 'Success: a real remote photo still replaces the in-memory avatar',
      accounts: ['pixlynote'],
      covers: ['handler:applyViewedProfileDoc'],
      async run(ctx) {
        const { page, a } = ctx;
        const r = await page.evaluate(() => {
          const logo = DIGITAL_ASSET_PRO_AVATAR;
          const other = PIXLYNOTE_SHUTTER_ICON;
          state.viewedCreator = { username: 'digitalassetpro', avatar: logo, fullName: 'Digital AssetPro' };
          applyViewedProfileDoc('digitalassetpro', { photoURL: other, avatar: other, fullName: 'Digital AssetPro' });
          return { applied: state.viewedCreator.avatar === other };
        });
        a.ok(r.applied, 'A usable remote photo is still applied');
      }
    },
    {
      name: 'Success: likes sync never writes avatar or photoURL, even when the in-memory photo is the silhouette',
      accounts: ['pixlynote', 'business'],
      covers: ['handler:syncAllLikesToFirestore'],
      async run(ctx) {
        const { page, a } = ctx;
        const withBlank = await likesPayload(page, await page.evaluate(() => NEUTRAL_BLANK_AVATAR));
        const withLogo = await likesPayload(page, await page.evaluate(() => DIGITAL_ASSET_PRO_AVATAR));
        a.ok(withBlank.count >= 1 && withLogo.count >= 1, 'The likes sync still writes its other fields');
        a.ok(!withBlank.hasAvatar && !withBlank.hasPhotoURL, 'Silhouette in memory is not written: ' + JSON.stringify(withBlank));
        a.ok(!withLogo.hasAvatar && !withLogo.hasPhotoURL, 'Even a real in-memory logo is not written by a likes sync: ' + JSON.stringify(withLogo));
      }
    },
    {
      name: 'Success: persistPublicUserFields and the Account Center snapshot omit the placeholder so a merge cannot overwrite a stored photo',
      accounts: ['pixlynote'],
      covers: ['handler:persistPublicUserFields', 'handler:sessionAccountSnapshot'],
      async run(ctx) {
        const { page, a, account } = ctx;
        const r = await page.evaluate(({ username }) => {
          const blank = NEUTRAL_BLANK_AVATAR;
          const captured = [];
          const prevReady = window.firebaseReady;
          const prevFb = window.firebase;
          window.firebaseReady = true;
          window.firebase = {
            db: {},
            doc: function (db, col, id) { return { col, id }; },
            setDoc: async function (ref, payload) { captured.push({ ref, payload }); return true; }
          };
          try {
            persistPublicUserFields({ username: username, avatar: blank, bio: 'x', businessVerificationStatus: 'approved' });
          } finally {
            window.firebaseReady = prevReady;
            window.firebase = prevFb;
          }
          const payload = captured.length ? captured[0].payload : null;
          const snap = sessionAccountSnapshot({ username: 'digitalassetpro', avatar: blank, accountType: 'business', fullName: 'Digital AssetPro' });
          const snapLogo = sessionAccountSnapshot({ username: 'digitalassetpro', avatar: DIGITAL_ASSET_PRO_AVATAR, accountType: 'business', fullName: 'Digital AssetPro' });
          return {
            wroteAvatar: !!(payload && Object.prototype.hasOwnProperty.call(payload, 'avatar')),
            wroteStatus: !!(payload && payload.businessVerificationStatus === 'approved'),
            snapHasAvatar: Object.prototype.hasOwnProperty.call(snap, 'avatar'),
            snapLogoKept: snapLogo.avatar === DIGITAL_ASSET_PRO_AVATAR
          };
        }, { username: account.username });
        a.ok(r.wroteStatus, 'Verification (and other) public fields still persist');
        a.ok(!r.wroteAvatar, 'A placeholder avatar is omitted from the public-doc write');
        a.ok(!r.snapHasAvatar, 'Account Center snapshot omits the placeholder so a merge keeps the previous photo');
        a.ok(r.snapLogoKept, 'Account Center snapshot still includes a real photo');
      }
    }
  ]
};
