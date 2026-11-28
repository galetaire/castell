'use strict';

const https = require('https');
const certs = require('./certs');
const dns = require('./dns');
const nostr = require('./nostr');

// Node reports a refused connection to "localhost" as an AggregateError with no message.
const errorText = e => e.code || e.message || (e.errors && e.errors[0] && e.errors[0].code) || String(e);

// GET a path (/ by default) over TLS with the site's name, and report the
// status and the served key's TLSA value (with the body, when asked for).
function fetchServed(host, port, servername, {path = '/', body = false} = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host, port, servername, path, method: 'GET',
      headers: {Host: servername},
      // The certificate is self-signed; what matters is whether its key matches the TLSA record
      rejectUnauthorized: false,
      agent: false,
      timeout: 6000,
    }, res => {
      const cert = res.socket.getPeerX509Certificate();
      const served = {
        status: res.statusCode,
        headers: res.headers,
        tlsa: cert ? certs.tlsaFromCert(cert) : null,
        issuer: cert ? cert.issuer.split('\n').join(', ') : 'none',
      };
      if (!body) {
        res.resume();
        return resolve(served);
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({...served, body: Buffer.concat(chunks).toString('utf8')}));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end();
  });
}

function describeStatus(site, status) {
  if (site.mode === 'proxy' && status >= 502 && status <= 504) {
    return {status: 'warn', detail: `the app at ${site.upstream} is not answering (HTTP ${status})`};
  }
  if (site.mode === 'static' && status === 404) {
    return {status: 'warn', detail: 'no index.html at the top of the site folder (HTTP 404)'};
  }
  return null;
}

async function checkCaddy(site, tlsa, caddy) {
  const check = {id: 'caddy', label: 'Caddy serves the site with your key'};
  try {
    const served = await fetchServed(caddy.host, caddy.port, site.name);
    if (served.tlsa !== tlsa) {
      return {...check, status: 'fail', detail: `Caddy is serving a different certificate (issued by ${served.issuer}). It reloads a few seconds after a change; try again shortly.`};
    }
    return {...check, status: 'ok', detail: `HTTP ${served.status}, certificate matches the TLSA value`, ...describeStatus(site, served.status)};
  } catch (e) {
    return {...check, status: 'fail', detail: `could not reach Caddy (${errorText(e)}). Check that the app's caddy container is running.`};
  }
}

// Looks up one record and turns the answer into a check result. matches(values) decides success.
async function checkRecord(check, server, name, type, matches, describeMismatch) {
  let result;
  try {
    result = await dns.query(server, name, type);
  } catch (e) {
    return {...check, status: 'warn', detail: `could not ask ${server} (${errorText(e)})`};
  }
  const values = result.answers.map(answer => answer.value);
  if (result.rcode === 'REFUSED') {
    return {...check, status: 'fail', detail: `${server} does not host this zone. Create the zone at your DNS host, or change the DNS server in Castell's settings.`};
  }
  if (!values.length) {
    return {...check, status: 'fail', detail: `no ${type} record published (${result.rcode}). Add it at your DNS host.`};
  }
  if (!matches(values)) return {...check, status: 'fail', detail: describeMismatch(values)};
  if (result.authenticated) return {...check, status: 'ok', detail: 'published, validated with DNSSEC'};
  if (result.signed) return {...check, status: 'ok', detail: 'published and DNSSEC-signed'};
  return {...check, status: 'warn', detail: 'published, but without DNSSEC signatures. DANE needs a signed zone; check the DS record in Bob Wallet and DNSSEC at your DNS host.'};
}

function checkA(site, settings) {
  const check = {id: 'dns-a', label: `A record for ${site.name}`};
  const ipName = settings.reach === 'vps' ? 'VPS IP' : 'public IP';
  if (!settings.publicIp) return {...check, status: 'warn', detail: `set your ${ipName} in Castell first`};
  return checkRecord(check, settings.dnsServer, site.name, 'A',
    values => values.includes(settings.publicIp),
    values => `points to ${values.join(', ')}, not your ${ipName} ${settings.publicIp}`);
}

function checkTlsa(site, tlsa, settings) {
  const name = `_443._tcp.${site.name}`;
  const expected = `3 1 1 ${tlsa}`;
  return checkRecord({id: 'dns-tlsa', label: `TLSA record for ${name}`}, settings.dnsServer, name, 'TLSA',
    values => values.includes(expected),
    values => `found ${values.join(', ')}, but this site's key needs ${expected}`);
}

// Through the public address, as a visitor would arrive. Many routers can't loop
// a connection from inside the network back in ("NAT loopback"), so with a port
// forward a failure here isn't conclusive; a phone on mobile data is the real test.
// A VPS is outside the network, so with one a failure is a real failure.
async function checkPublic(site, tlsa, settings) {
  const vps = settings.reach === 'vps';
  const check = {id: 'public', label: vps ? 'Reachable through your VPS, port 443' : 'Reachable on your public IP, port 443'};
  if (!settings.publicIp) return {...check, status: 'warn', detail: `set your ${vps ? 'VPS' : 'public'} IP in Castell first`};
  try {
    const served = await fetchServed(settings.publicIp, 443, site.name);
    if (served.tlsa !== tlsa) {
      return {
        ...check, status: 'fail',
        detail: `${settings.publicIp}:443 answers with a different certificate (issued by ${served.issuer}). ` + (vps
          ? "The VPS must pass TCP through to this Umbrel's port 8443 without decrypting it."
          : "Check that the router forwards to this Umbrel's port 8443, and that no proxy sits in between."),
      };
    }
    return {...check, status: 'ok', detail: `${settings.publicIp}:443 answers with your certificate (HTTP ${served.status})`};
  } catch (e) {
    if (vps) {
      return {
        ...check, status: 'fail',
        detail: `no answer from ${settings.publicIp}:443 (${errorText(e)}). Check that the proxy is running on the VPS and that the tunnel to this Umbrel is connected.`,
      };
    }
    return {
      ...check, status: 'warn',
      detail: `no answer from inside your network (${errorText(e)}). Your router may not support NAT loopback, so test from a phone on mobile data.`,
    };
  }
}

// ---------- Nostr (NOSTR-RECORD.md) ----------

// One check per identity: its _nostr TXT record names the same key.
function checkNostrRecord(site, identity, settings) {
  const id = nostr.display(identity.local, site.name);
  const name = nostr.owner(identity.local, site.name);
  const parsed = values => values.map(nostr.parseTxt).filter(Boolean);
  return checkRecord({id: `nostr-${identity.local}`, label: `Nostr record for ${id}`}, settings.dnsServer, name, 'TXT',
    values => {
      const keys = new Set(parsed(values).map(r => r.pk));
      return keys.size === 1 && keys.has(identity.pubkey);
    },
    values => {
      const keys = [...new Set(parsed(values).map(r => r.pk))];
      if (!keys.length) return `${name} has TXT records, but none starts with v=nostr1;pk=`;
      if (keys.length > 1) return `${name} names ${keys.length} different keys, so clients treat it as invalid. Keep one record.`;
      return `${name} names another key (${nostr.hexToNpub(keys[0]).slice(0, 16)}…), not ${nostr.hexToNpub(identity.pubkey).slice(0, 16)}…`;
    });
}

// Caddy serves /.well-known/nostr.json with every identity, as NIP-05 clients expect.
async function checkNostrJson(site, caddy) {
  const check = {id: 'nostr-json', label: `NIP-05 file at https://${site.name}/.well-known/nostr.json`};
  let served;
  try {
    served = await fetchServed(caddy.host, caddy.port, site.name, {path: '/.well-known/nostr.json?name=_', body: true});
  } catch (e) {
    return {...check, status: 'fail', detail: `could not reach Caddy (${errorText(e)})`};
  }
  if (served.status >= 300 && served.status < 400) return {...check, status: 'fail', detail: `Caddy answers with a redirect (HTTP ${served.status}); NIP-05 clients ignore redirects`};
  if (served.status !== 200) return {...check, status: 'fail', detail: `HTTP ${served.status}. Caddy reloads a few seconds after a change; try again shortly.`};
  let doc;
  try {
    doc = JSON.parse(served.body);
  } catch (e) {
    return {...check, status: 'fail', detail: 'the file Caddy serves is not JSON'};
  }
  const missing = site.nostr.filter(i => !doc.names || doc.names[i.local] !== i.pubkey);
  if (missing.length) return {...check, status: 'fail', detail: `missing or different: ${missing.map(i => nostr.display(i.local, site.name)).join(', ')}`};
  if (served.headers['access-control-allow-origin'] !== '*') return {...check, status: 'warn', detail: 'served without Access-Control-Allow-Origin: *, so web clients can\'t read it'};
  return {...check, status: 'ok', detail: `serves ${site.nostr.length === 1 ? 'the identity' : `all ${site.nostr.length} identities`}, readable by web clients`};
}

function nostrChecks(site, settings, caddy) {
  if (!site.nostr || !site.nostr.length) return [];
  return [...site.nostr.map(identity => checkNostrRecord(site, identity, settings)), checkNostrJson(site, caddy)];
}

async function run(site, tlsa, settings, caddy) {
  return Promise.all([
    checkCaddy(site, tlsa, caddy),
    checkA(site, settings),
    checkTlsa(site, tlsa, settings),
    checkPublic(site, tlsa, settings),
    ...nostrChecks(site, settings, caddy),
  ]);
}

module.exports = {run};
