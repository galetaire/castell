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
3. Keep the records whose value starts with `v=nostr1`. If none, the
   identifier isn't valid. If they name more than one `pk`, it's ambiguous and
   isn't valid either.
4. It's valid for the key in `pk`. To display it on a profile, the profile's
   kind `0` event must also claim it (`"nip05": "<local>@<name>"`), so both
   sides point at each other.
5. As NIP-05 says, follow keys, not names. If the record later names another
   key, keep following the old key and stop showing the identifier for it.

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
the name itself, `nostr:<npub>` (also `nostr=` or a bare `npub`). Readers MAY
accept it as a fallback for `_@<name>` when no `_nostr` record exists.
Publishers can keep both: they live at different owner names and don't clash.

## Why a separate owner name

- `TXT` records at the name itself are shared by many uses (verification
  tokens, nostr.name, SPF-like policies); `_nostr` keeps one lookup to one purpose.
- Underscore names can't be hostnames, so they can't clash with a site.
- Each local part gets its own record, so a lookup returns only what it needs.
