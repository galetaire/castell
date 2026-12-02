'use strict';

// Nostr identities on a Handshake name (NOSTR-RECORD.md): the `_nostr` TXT
// records to publish, and the NIP-05 nostr.json file Caddy serves beside them.
const fs = require('fs');
const path = require('path');
const state = require('./state');
const {UserError} = require('./errors');

const MAX_IDENTITIES = 20;
const MAX_RELAYS = 5;
// NIP-17 asks inbox lists to stay small: one to three relays
const MAX_INBOX = 3;
const MAX_TXT = 255;
const LOCAL_RE = /^(_|[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?)$/;
const HEX_RE = /^[0-9a-f]{64}$/;
const RELAY_RE = /^wss?:\/\/[^\s,;"\\]+$/i;

// ---------- bech32 (BIP-173), for npub ----------

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

const hrpExpand = hrp => [...hrp].map(c => c.charCodeAt(0) >> 5).concat([0], [...hrp].map(c => c.charCodeAt(0) & 31));

function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0;
  const out = [];
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & ((1 << to) - 1));
    }
  }
  if (pad) {
    if (bits) out.push((acc << (to - bits)) & ((1 << to) - 1));
  } else if (bits >= from || ((acc << (to - bits)) & ((1 << to) - 1))) {
    return null;
  }
  return out;
}

function npubToHex(npub) {
  const str = npub.toLowerCase();
  const sep = str.lastIndexOf('1');
  if (str.slice(0, sep) !== 'npub') return null;
  const data = [...str.slice(sep + 1)].map(c => CHARSET.indexOf(c));
  if (data.length < 6 || data.includes(-1)) return null;
  if (polymod(hrpExpand('npub').concat(data)) !== 1) return null;
  const bytes = convertBits(data.slice(0, -6), 5, 8, false);
  if (!bytes || bytes.length !== 32) return null;
  return Buffer.from(bytes).toString('hex');
}

function hexToNpub(hex) {
  const data = convertBits([...Buffer.from(hex, 'hex')], 8, 5, true);
  const values = hrpExpand('npub').concat(data, [0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map(i => (mod >> (5 * (5 - i))) & 31);
  return 'npub1' + data.concat(checksum).map(v => CHARSET[v]).join('');
}

// ---------- validation ----------

function normalizePubkey(input) {
  const text = String(input || '').trim().replace(/^nostr:/i, '');
  if (HEX_RE.test(text.toLowerCase())) return text.toLowerCase();
  if (/^npub1/i.test(text)) {
    const hex = npubToHex(text);
    if (hex) return hex;
    throw new UserError(`"${text.slice(0, 20)}…" is not a valid npub (the checksum doesn't match). Copy it again from your Nostr app.`);
  }
  throw new UserError('Enter the public key as an npub (npub1…) or 64 hex characters. Never your nsec.');
}

function normalizeLocal(input) {
  const local = String(input ?? '').trim().toLowerCase() || '_';
  if (!LOCAL_RE.test(local)) {
    throw new UserError(`"${local}" can't be a Nostr name here. Use "_" for the name itself, or letters, digits, "-" and "_" (no dots).`);
  }
  return local;
}

// A relay list, as an array or text separated by commas or spaces.
// kind: what the list is called in messages ("relays" or "inbox relays").
function normalizeRelays(input, {max = MAX_RELAYS, kind = 'relays'} = {}) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[\s,]+/);
  const relays = [...new Set(list.map(r => String(r).trim().replace(/\/+$/, '')).filter(Boolean))];
  for (const relay of relays) {
    if (!RELAY_RE.test(relay)) throw new UserError(`"${relay}" is not a relay address. Relays start with wss://.`);
  }
  if (relays.length > max) throw new UserError(`Up to ${max} ${kind} per identity.`);
  return relays;
}

// The identities a site publishes: [{local, pubkey, relays, inbox?}], locals
// unique. inbox (NIP-17 inbox relays) is only kept when it lists some.
function normalizeIdentities(input) {
  if (!Array.isArray(input)) throw new UserError('Expected a list of Nostr identities.');
  if (input.length > MAX_IDENTITIES) throw new UserError(`Up to ${MAX_IDENTITIES} Nostr identities per name.`);
  const seen = new Set();
  return input.map(entry => {
    const identity = {
      local: normalizeLocal(entry && entry.local),
      pubkey: normalizePubkey(entry && entry.pubkey),
      relays: normalizeRelays(entry && entry.relays),
    };
    const inbox = normalizeRelays(entry && entry.inbox, {max: MAX_INBOX, kind: 'inbox relays'});
    if (inbox.length) identity.inbox = inbox;
    const label = identity.local === '_' ? 'the name itself' : `${identity.local}@`;
    if (seen.has(identity.local)) throw new UserError(`There are two identities for ${label}. Keep one.`);
    seen.add(identity.local);
    const value = txtValue(identity);
    if (Buffer.byteLength(value) > MAX_TXT) {
      throw new UserError(`The record for ${label} would be ${Buffer.byteLength(value)} bytes; a TXT string holds ${MAX_TXT}. List fewer or shorter relays.`);
    }
    return identity;
  });
}

// ---------- records and files ----------

// "_" is the name itself (shown as just the name, NIP-05's _@name)
const display = (local, name) => (local === '_' ? name : `${local}@${name}`);
const owner = (local, name) => (local === '_' ? `_nostr.${name}` : `${local}._nostr.${name}`);
// The owner as entered inside the name's zone at the DNS host
const relativeOwner = local => (local === '_' ? '_nostr' : `${local}._nostr`);

function txtValue({pubkey, relays, inbox}) {
  const list = (key, urls) => (urls && urls.length ? `;${key}=${urls.join(',')}` : '');
  return `v=nostr1;pk=${pubkey}${list('relays', relays)}${list('inbox', inbox)}`;
}

const splitList = text => (text ? text.split(',').map(r => r.trim()).filter(Boolean) : []);

// A TXT value as published, into {v, pk, relays, inbox}; null if it isn't a nostr1 record.
function parseTxt(value) {
  const fields = {};
  for (const part of String(value).split(';')) {
    const at = part.indexOf('=');
    if (at > 0) fields[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  if (fields.v !== 'nostr1' || !HEX_RE.test((fields.pk || '').toLowerCase())) return null;
  return {
    v: fields.v,
    pk: fields.pk.toLowerCase(),
    relays: splitList(fields.relays),
    inbox: splitList(fields.inbox),
  };
}

// NIP-05: {"names": {local: hex}, "relays": {hex: [urls]}}. NIP-05 has no
// inbox list, so inbox relays are only in the TXT record.
function nostrJson(identities) {
  const doc = {names: {}};
  for (const {local, pubkey} of identities) doc.names[local] = pubkey;
  const withRelays = identities.filter(i => i.relays.length);
  if (withRelays.length) {
    doc.relays = {};
    for (const {pubkey, relays} of withRelays) doc.relays[pubkey] = relays;
  }
  return JSON.stringify(doc, null, 2) + '\n';
}

// Beside key.pem, outside site/, so uploading or emptying the site doesn't touch it
const jsonFile = name => path.join(state.siteDir(name), 'nostr.json');

// Writes (or removes) a site's nostr.json to match its identities.
function writeFile(site) {
  const file = jsonFile(site.name);
  if (site.nostr && site.nostr.length) {
    if (fs.existsSync(state.siteDir(site.name))) state.writeAtomic(file, nostrJson(site.nostr));
  } else {
    fs.rmSync(file, {force: true});
  }
}

// What the UI shows: each identity with its npub and the record to publish
function view(site) {
  return (site.nostr || []).map(identity => ({
    ...identity,
    npub: hexToNpub(identity.pubkey),
    identifier: display(identity.local, site.name),
    owner: owner(identity.local, site.name),
    relativeOwner: relativeOwner(identity.local),
    value: txtValue(identity),
  }));
}

module.exports = {
  npubToHex, hexToNpub, normalizePubkey, normalizeLocal, normalizeRelays, normalizeIdentities,
  display, owner, relativeOwner, txtValue, parseTxt, nostrJson, jsonFile, writeFile, view,
};
