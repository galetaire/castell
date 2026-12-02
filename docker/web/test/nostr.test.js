'use strict';

const assert = require('assert/strict');
const {test} = require('node:test');
const caddy = require('../lib/caddy');
const dns = require('../lib/dns');
const nostr = require('../lib/nostr');

// NIP-19's test vector
const HEX = '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d';
const NPUB = 'npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6';

test('npub and hex convert both ways', () => {
  assert.equal(nostr.npubToHex(NPUB), HEX);
  assert.equal(nostr.hexToNpub(HEX), NPUB);
  assert.equal(nostr.normalizePubkey(NPUB.toUpperCase()), HEX);
  assert.equal(nostr.normalizePubkey(`nostr:${NPUB}`), HEX);
  assert.equal(nostr.normalizePubkey(HEX.toUpperCase()), HEX);
});

test('bad keys are refused, with a reason', () => {
  const typo = NPUB.slice(0, -1) + (NPUB.endsWith('6') ? '7' : '6');
  assert.throws(() => nostr.normalizePubkey(typo), /checksum/);
  assert.throws(() => nostr.normalizePubkey('nsec1abc'), /npub/);
  assert.throws(() => nostr.normalizePubkey(HEX.slice(1)), /64 hex/);
});

test('identities: locals, relays and the 255-byte limit', () => {
  const [root, ana] = nostr.normalizeIdentities([
    {pubkey: NPUB, relays: 'wss://relay.damus.io/, wss://nos.lol'},
    {local: 'Ana', pubkey: HEX, relays: []},
  ]);
  assert.deepEqual(root, {local: '_', pubkey: HEX, relays: ['wss://relay.damus.io', 'wss://nos.lol']});
  assert.equal(ana.local, 'ana');
  assert.throws(() => nostr.normalizeIdentities([{pubkey: HEX}, {local: '_', pubkey: HEX}]), /two identities/);
  assert.throws(() => nostr.normalizeIdentities([{local: 'a.b', pubkey: HEX}]), /no dots/);
  assert.throws(() => nostr.normalizeIdentities([{pubkey: HEX, relays: 'https://example.com'}]), /wss:\/\//);
  const long = Array.from({length: 5}, (_, i) => `wss://relay-number-${i}.a-rather-long-domain-name.example`);
  assert.throws(() => nostr.normalizeIdentities([{pubkey: HEX, relays: long}]), /255/);
});

test('identities: inbox relays', () => {
  const [hola, ana] = nostr.normalizeIdentities([
    {local: 'hola', pubkey: HEX, relays: [], inbox: 'wss://ona.ismael/, wss://nos.lol'},
    {local: 'ana', pubkey: HEX, relays: [], inbox: ''},
  ]);
  assert.deepEqual(hola, {local: 'hola', pubkey: HEX, relays: [], inbox: ['wss://ona.ismael', 'wss://nos.lol']});
  // No inbox: the identity is stored as before
  assert.deepEqual(ana, {local: 'ana', pubkey: HEX, relays: []});
  const four = ['a', 'b', 'c', 'd'].map(h => `wss://${h}.example`);
  assert.throws(() => nostr.normalizeIdentities([{pubkey: HEX, inbox: four}]), /Up to 3 inbox relays/);
  assert.throws(() => nostr.normalizeIdentities([{pubkey: HEX, inbox: 'https://example.com'}]), /wss:\/\//);
  // relays and inbox together count toward the 255-byte string
  const long = Array.from({length: 3}, (_, i) => `wss://relay-number-${i}.a-rather-long-domain-name.example`);
  assert.throws(() => nostr.normalizeIdentities([{pubkey: HEX, relays: long, inbox: long}]), /255/);
});

test('record owner, value and parsing', () => {
  assert.equal(nostr.owner('_', 'ismael'), '_nostr.ismael');
  assert.equal(nostr.owner('ana', 'ismael'), 'ana._nostr.ismael');
  assert.equal(nostr.display('_', 'ismael'), 'ismael');
  const value = nostr.txtValue({pubkey: HEX, relays: ['wss://nos.lol']});
  assert.equal(value, `v=nostr1;pk=${HEX};relays=wss://nos.lol`);
  assert.deepEqual(nostr.parseTxt(value), {v: 'nostr1', pk: HEX, relays: ['wss://nos.lol'], inbox: []});
  assert.deepEqual(nostr.parseTxt(` v=nostr1 ; PK=${HEX.toUpperCase()} ; extra=1`), {v: 'nostr1', pk: HEX, relays: [], inbox: []});
  const withInbox = nostr.txtValue({pubkey: HEX, relays: ['wss://nos.lol'], inbox: ['wss://ona.ismael', 'wss://nos.lol']});
  assert.equal(withInbox, `v=nostr1;pk=${HEX};relays=wss://nos.lol;inbox=wss://ona.ismael,wss://nos.lol`);
  assert.deepEqual(nostr.parseTxt(withInbox), {v: 'nostr1', pk: HEX, relays: ['wss://nos.lol'], inbox: ['wss://ona.ismael', 'wss://nos.lol']});
  assert.equal(nostr.txtValue({pubkey: HEX, relays: [], inbox: ['wss://nos.lol']}), `v=nostr1;pk=${HEX};inbox=wss://nos.lol`);
  assert.equal(nostr.parseTxt(`v=nostr2;pk=${HEX}`), null);
  assert.equal(nostr.parseTxt(`nostr:${NPUB}`), null);
});

test('nostr.json follows NIP-05', () => {
  const doc = JSON.parse(nostr.nostrJson([
    {local: '_', pubkey: HEX, relays: ['wss://nos.lol']},
    {local: 'ana', pubkey: 'ab'.repeat(32), relays: []},
  ]));
  assert.deepEqual(doc, {names: {_: HEX, ana: 'ab'.repeat(32)}, relays: {[HEX]: ['wss://nos.lol']}});
  assert.deepEqual(JSON.parse(nostr.nostrJson([{local: '_', pubkey: HEX, relays: []}])), {names: {_: HEX}});
});

test('TXT answers are parsed, joining multiple strings', () => {
  const name = Buffer.from([1, 0x78, 0]); // "x."
  const strings = Buffer.from([3, ...Buffer.from('abc'), 2, ...Buffer.from('de')]);
  const rr = Buffer.concat([Buffer.from([0xc0, 12]), Buffer.from([0, 16, 0, 1, 0, 0, 1, 44, 0, strings.length]), strings]);
  const head = Buffer.from([0, 0, 0x84, 0, 0, 1, 0, 1, 0, 0, 0, 0]);
  const packet = Buffer.concat([head, name, Buffer.from([0, 16, 0, 1]), rr]);
  assert.deepEqual(dns.parseResponse(packet).answers, [{type: 'TXT', value: 'abcde'}]);
});

test('the Caddyfile serves nostr.json for the name only when it has identities', () => {
  const base = {name: 'ismael', certFile: 'cert-1.pem', mode: 'proxy', upstream: '10.0.0.2:3000'};
  const plain = caddy.render([base]);
  assert.doesNotMatch(plain, /nostr/);
  assert.match(plain, /\n\treverse_proxy 10\.0\.0\.2:3000\n/);

  const withNostr = caddy.render([{...base, nostr: [{local: '_', pubkey: HEX, relays: []}]}]);
  assert.match(withNostr, /@nostr \{\n\t\thost ismael\n\t\tpath \/\.well-known\/nostr\.json\n\t\}/);
  assert.match(withNostr, /header Access-Control-Allow-Origin \*/);
  assert.match(withNostr, /root \* \/castell\/sites\/ismael\n\t\trewrite \* \/nostr\.json\n\t\tfile_server/);
  assert.match(withNostr, /handle \{\n\t\treverse_proxy 10\.0\.0\.2:3000\n\t\}/);
});
