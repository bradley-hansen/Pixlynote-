'use strict';
// Loads the exact Direct Messages data core from index.html (<script id="pixly-dm-core">) so the emulator
// tests run the same code the app ships, not a copy.
const fs = require('fs');
const path = require('path');
const fsMod = require('firebase/firestore');

function loadCoreFactory() {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const m = html.match(/<script id="pixly-dm-core">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('pixly-dm-core block not found in index.html');
  // Same realm on purpose (Firestore rejects objects from another vm realm as "custom objects").
  const holder = {};
  new Function('globalThis', 'window', m[1])(holder, undefined);
  if (typeof holder.createPixlyDmCore !== 'function') throw new Error('createPixlyDmCore missing');
  return holder.createPixlyDmCore;
}

// The firebase surface the app passes in (window.firebase has the same names).
function fbFor(db) {
  return {
    db,
    doc: fsMod.doc, collection: fsMod.collection, query: fsMod.query, where: fsMod.where,
    orderBy: fsMod.orderBy, limit: fsMod.limit, onSnapshot: fsMod.onSnapshot, runTransaction: fsMod.runTransaction,
    setDoc: fsMod.setDoc, getDoc: fsMod.getDoc, serverTimestamp: fsMod.serverTimestamp
  };
}

module.exports = { loadCoreFactory, fbFor };
