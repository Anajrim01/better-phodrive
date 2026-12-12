# Google Photos public share protocol notes

Status: research notes extracted from the Google share protocol spike (stripped from 27 files / 3,590 lines down to the protocol findings needed for future work). Pairs with the APK-backed enumeration research in [#89](https://github.com/Anajrim01/better-phodrive/pull/89).

Production public sharing currently uses Phodrive-hosted snapshots ([#90](https://github.com/Anajrim01/better-phodrive/pull/90)). Nothing in this note is wired into production routes, schemas, or UI.

## Owner RPC endpoints

All RPCs accept `POST` with standard authenticated `rpcHeaders` (`redirect: 'manual'`) and protobuf request/response bodies.

Base host: `https://photosdata-pa.googleapis.com/6439526531001121323`

| Operation         | URL                                                                                                                                     | Request fields                                                                                                                                                                                  | Response fields                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Create album      | `${BASE}/8386163679468898444`                                                                                                           | `1`: title (utf8), `2`: timestamp ms, `3`: `1`, repeated `4`: `{ 1: { 1: mediaKey } }`, `6`: empty msg, `7`: `{ 1: 3 }`, `8`: device (`{ 3: "Pixel XL", 4: "Google", 5: 28 }`)                  | `1.1`: opaque `albumKey`                                                                     |
| Remove album      | `${BASE}/11165707358190966680`                                                                                                          | `1`: `albumKey`                                                                                                                                                                                 | Empty body (`0` bytes)                                                                       |
| Create envelope   | `${BASE}/11663664809460121647`                                                                                                          | `3`: permissions, `4`: album ref (`{ 1: 1, 2: { 1: { 1: albumKey } }, 9: 2, 10: title }`), `5`: client info mask, `8`: timestamp ms, repeated `9`: `[4, 2, 3, 6, 7, 8]`, `10`: client info mask | `1`: opaque `envelopeKey`, optional `2`: `pendingShortUrl` (`https://photos.app.goo.gl/...`) |
| Delete envelope   | `${BASE}/8089014401670041416`                                                                                                           | `1`: `envelopeKey`                                                                                                                                                                              | Empty body (`0` bytes)                                                                       |
| Update link state | `https://photosdata-pa.googleapis.com/$rpc/social.frontend.photos.sharingdata.v1.PhotosSharingDataService/PhotosUpdateLinkSharingState` | `1`: `{ 1: envelopeKey }`, `2`: state (`1` = disabled, `2` = enabled)                                                                                                                           | Enable: `1.1`: `shortUrl`, `2`: opaque `authKey`. Disable: empty body (`0` bytes)            |

### Envelope permission & client info masks

- **Permissions (`3`)**: `{ 2: 1, 5: 1, repeated 7: { 1: { 1: class - 1, 2: type - 1 }, 2: 0 } }` for `(class, type)` pairs `[3,2], [3,3], [2,2], [2,3], [4,2]`.
- **Client info (`5`, `10`)**: `{ 1: { empty message at fields 2, 3, 4, 5, 6, 7, 8, 10, 12, 13, 15, 18, 20 } }`.

## Public share resolution & listing (unauthenticated)

Public probes must never send owner credentials (`redirect: 'manual'`).

1. **Resolve short URL**: `GET https://photos.app.goo.gl/<id>` returns a redirect to canonical `https://photos.google.com/share/<uid>?key=<key>`.
2. **Extract initial listing RPC**: fetch the canonical album HTML and match inline service declarations:
    ```regex
    /id\s*:\s*'([A-Za-z0-9_]+)'\s*,\s*(?:ext\s*:\s*[-+\d.Ee]+\s*,\s*)?request\s*:\s*(\[[^\]]*\])/g
    ```
    Select the unique entry whose `request` array has `length >= 4`, `request[0] === uid`, `request.includes(key)`, and `request[1] === null` (page token slot).
3. **Paginate via `batchexecute`**:
    - Endpoint: `POST https://photos.google.com/_/PhotosUi/data/batchexecute?rpcids=<rpcId>&source-path=/share/<uid>&hl=en`
    - Body: `f.req` form payload containing `[[[rpcId, JSON.stringify(requestWithTokenAtSlot1), null, "generic"]]]`
    - Response lines starting with `[` hold frames `["wrb.fr", rpcId, "<json>"]`.
4. **Parsed listing page slots** (unconfirmed against live changes; verify before product use):
    - `page[1]`: item entries; each entry has `entry[0]` = item id, `entry[1][0]` = media URL (on allowed Google media hosts; append `=d` for raw download), `entry[3]` = optional dedup key.
    - `page[2]`: `nextPageToken` (`null` or `""` when exhausted).
    - `page[3][21]`: total item count.

## Public byte-range & revocation verification checklist

- **Exact range reads**: send `GET` with `Origin`, `Range: bytes=<start>-<end>`, and `Accept-Encoding: identity`. Confirm HTTP `206`, exact `Content-Range: bytes <start>-<end>/<total>`, matching byte length/payload hash, and CORS headers (`Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`) if browser-direct reads are considered.
- **Public probe classification**:
    - Live: `200`, `206`
    - Stopped: `401`, `403`, `404`, `410`
    - Ambiguous/unknown: redirects to unexpected hosts or `5xx` (never assume revoked without verification)
- **Teardown safety**: an empty protobuf acknowledgment from `DeleteEnvelope` / `RemoveAlbum` / disable link is not proof the public URL stopped serving. Teardown retries are only safe on explicit refusal; ambiguous responses must be reconciled against provider state (see `PhotosSyncSharedCollections` in [#89](https://github.com/Anajrim01/better-phodrive/pull/89)) and by probing every observed short URL and media URL.
