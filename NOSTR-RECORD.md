# The `_nostr` record: Nostr identities on Handshake names

Version `nostr1`, draft. Implemented in Castell (next release).

A Handshake name owner publishes which Nostr public key speaks for the name in
a DNSSEC-signed `TXT` record. A client resolving the name with a Handshake
resolver can then check the key **without HTTP, TLS or any web server**. The
trust comes from the Handshake root (the name's `DS` record on-chain) and the
DNSSEC chain below it.

It's the DNS counterpart of [NIP-05](https://github.com/nostr-protocol/nips/blob/master/05.md),
and uses the same identifiers: `bob@ismael`, or just `ismael` for `_@ismael`.

## Owner name

| Identifier | Record owner |
|---|---|
| `_@<name>`, shown as `<name>` | `_nostr.<name>` |
| `<local>@<name>` | `<local>._nostr.<name>` |

`<local>` is the NIP-05 local part, lower-cased, limited to `a-z`, `0-9`, `-`
and `_` (no `.`, which would add a DNS label). `<name>` is a Handshake name or
one of its subdomains (`blog.ismael` gives `_nostr.blog.ismael`).

## Value

One `TXT` record per identity, made of `key=value` pairs separated by `;`:

```
v=nostr1;pk=<hex public key>[;relays=<url>[,<url>...]][;inbox=<url>[,<url>...]]
```

| Key | Required | Meaning |
|---|---|---|
| `v` | yes, first | Always `nostr1`. Records with any other `v` are ignored. |
| `pk` | yes | The public key, 64 lower-case hex characters (not `npub`), as in NIP-05. |
| `relays` | no | Comma-separated relay URLs (`wss://` or `ws://`) where the key publishes, like NIP-05's `relays`. |
| `inbox` | no | Comma-separated relay URLs (`wss://` or `ws://`) where the identity receives private messages ([NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md)), one to three of them. See [The `inbox` key](#the-inbox-key). |

Unknown keys are ignored, so later versions can add some. Spaces around `;`,
`=` and `,` are ignored. Publishers keep the value within one 255-byte string;
readers join the strings of a record, so a longer value still parses.

Example, for `ismael`, `ana@ismael` and `hola@ismael`:

```
_nostr.ismael.       300 IN TXT "v=nostr1;pk=42a819c635a6b6ea09e62dff3cc78bdf08b4d00a4b037893e0acd569f6f68978;relays=wss://relay.damus.io"
ana._nostr.ismael.   300 IN TXT "v=nostr1;pk=ffa6edf6ac56d4501b81f5b0c875790a82bc3ec7a082679879d2b074e2327032"
hola._nostr.ismael.  300 IN TXT "v=nostr1;pk=ffa6edf6ac56d4501b81f5b0c875790a82bc3ec7a082679879d2b074e2327032;inbox=wss://ona.ismael,wss://nos.lol"
```

### The `inbox` key

`inbox` says where to deliver private messages to the identity, as an `MX`
record does for email. It's the name's counterpart of NIP-17's kind `10050`
inbox list: the same kind of relays, but signed by the name instead of fetched
from a relay. A sender that has validated the record can deliver without
asking any relay first.

- Keep it to one to three relays, as NIP-17 asks of kind `10050` lists. Each
  should accept the identity's gift wraps (kind `1059`) and hand them only to
  the identity, after NIP-42 sign-in.
- List at least one relay that ordinary Nostr apps can reach. A relay at a
  Handshake name (`wss://ona.ismael`) only works for senders that resolve
  Handshake names.
- A sender uses `inbox` when it's present. Without it, the sender falls back
  to the key's kind `10050` list, fetched from `relays` or its usual relays.
- `relays` and `inbox` are separate lists; a relay can appear in both.

Readers that don't know `inbox` ignore it, like any unknown key, so adding it
doesn't change how they check the identity. A record with `pk`, one `relays`
URL and three `inbox` URLs still fits in one 255-byte string.

Publishers that rewrite a record (to change `relays`, say) must keep the
`inbox` key they found, and the other way round.

## Checking an identifier

1. Split the identifier into `<local>` and `<name>`; with no `@`, `<local>` is `_`.
2. Look up `TXT` at the owner name with a **DNSSEC-validating** Handshake
   resolver (hnsd, Dit, or your own validation). An answer that isn't
   validated isn't proof of anything: treat the identifier as unverified.
3. Keep the records whose value starts with `v=nostr1`. If none, try
   [the record at the name itself](#on-the-chain-the-record-at-the-name-itself).
   If they name more than one `pk`, it's ambiguous and isn't valid, and the
   name's own record isn't tried.
4. It's valid for the key in `pk`. To display it on a profile, the profile's
   kind `0` event must also claim it (`"nip05": "<local>@<name>"`), so both
   sides point at each other.
5. As NIP-05 says, follow keys, not names. If the record later names another
   key, keep following the old key and stop showing the identifier for it.

## On the chain: the record at the name itself

A Handshake name's on-chain record can hold `TXT` records, but only for the
name itself: the chain can't hold `_nostr.<name>`, which needs a nameserver.
So an owner without a nameserver (or who prefers the chain) can publish the
same value at `<name>` itself, with one more key saying which identifier it's
for:

```
v=nostr1;name=<local>;pk=<hex public key>[;relays=…][;inbox=…]
```

| Key | Meaning |
|---|---|
| `name` | The `<local>` part this record is for, lower-cased. Absent or `_` means `_@<name>`, the name itself. Records at `_nostr` owner names ignore it. |

Example, on the chain of `ismael` (set in a wallet such as Bob Wallet):

```
ismael.  IN TXT "v=nostr1;pk=42a819c635a6b6ea09e62dff3cc78bdf08b4d00a4b037893e0acd569f6f68978;inbox=wss://ona.ismael,wss://nos.lol"
ismael.  IN TXT "v=nostr1;name=hola;pk=ffa6edf6ac56d4501b81f5b0c875790a82bc3ec7a082679879d2b074e2327032;inbox=wss://nos.lol"
```

Reading it, when the identifier's `_nostr` record gives no valid key (no
record, not validated, or no answer at all):

1. Look up `TXT` at `<name>` itself, with the same DNSSEC-validating resolver.
   An answer that isn't validated proves nothing.
2. Keep the `v=nostr1` records whose `name` is the identifier's `<local>`.
   For `_@<name>`, [nostr.name](#compatibility-with-nostrname)'s records count
   too.
3. As for `_nostr`: none, not valid; more than one `pk`, ambiguous.

A valid `_nostr` record always wins, so an owner can move to a nameserver
later without removing the on-chain record first.

How resolvers answer it:

- **hnsd** (and Dit, which runs it) answers `TXT` at a top-level name from the
  chain, signed by its root key, even when the name also has nameservers.
- **hsd**'s root answers it from the chain only when the name has **no**
  nameservers; otherwise it refers the question to them, and the zone's own
  `TXT` at the name is what comes back. That is still the owner's, signed
  under the on-chain `DS`. So an owner relying on hsd-based resolvers should
  either have no nameservers or publish the same record in the zone too.
- A client that proves the chain itself (an Urkel proof against block headers
  it checked) reads the record directly, with no resolver at all.

Each `TXT` string holds up to 255 bytes, and the whole on-chain record (with
any `NS`, `DS` and glue) about 512, so two or three identities fit. A change is
a transaction, and resolvers see it once the name tree is next committed
(every 36 blocks, about 6 hours). Old values stay in the chain's history.

## Living with NIP-05

Most clients only know NIP-05, which fetches
`https://<name>/.well-known/nostr.json`. A name owner should serve that file as
well, with the same keys (Castell does both from one form):

- `Access-Control-Allow-Origin: *`, and no redirects, as NIP-05 requires;
- the `TXT` record is the source of truth. If the two disagree, a client that
  can read the record should believe the record.

Reaching `https://<name>` needs a Handshake resolver and DANE anyway, so for
Handshake users the `TXT` record is both simpler and stronger: it's signed
end to end, and needs no web server at all.

## Compatibility with nostr.name

[nostr.name](https://github.com/H4ckB4s3/nostr-name) reads a `TXT` record at
the name itself, often on the chain: `nostr:<npub>` (also `nostr=` or a bare
`npub`). Readers MAY accept it for `_@<name>` when no `_nostr` record exists,
in step 2 of [the record at the name itself](#on-the-chain-the-record-at-the-name-itself);
it gives the key only, no relays. Publishers can keep both: `_nostr` records
live at a different owner name and don't clash. nostr.name's numbered and
named variants (`nostr1:…` with `nostrname1:…`) aren't read.

## Why a separate owner name

`_nostr` comes first; the name itself is the fallback for when there's no
nameserver.

- `TXT` records at the name itself are shared by many uses (verification
  tokens, nostr.name, SPF-like policies); `_nostr` keeps one lookup to one purpose.
- Underscore names can't be hostnames, so they can't clash with a site.
- Each local part gets its own record, so a lookup returns only what it needs.
