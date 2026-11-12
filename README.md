# Dhru Fusion Pro Reseller API

Server-side PHP and Node.js examples for account/catalogue reads, paid order
placement, optional HTTPS feedback, and capability-based order status reads.

## Availability

Check `GET /account` before selecting a delivery workflow. The isolated polling
service is being rolled out to Dev first; this repository does **not** mean that
every production workspace already supports it. Use polling only when that
workspace advertises `data.capabilities.order_status`. Otherwise use the
workspace's supported callback workflow.

## API base and authentication

Use your Fusion Pro workspace domain:

```text
https://YOUR-WORKSPACE-DOMAIN/api/reseller/v1
```

Every request sends the generated API token:

```http
Authorization: Bearer YOUR_API_TOKEN
Accept: application/json
```

Create it in the reseller account's API Access screen. Use the API **token**,
not the separately returned API key. Keep it server-side, outside source
control, browser/mobile application code, URLs and logs.

The token selects a wallet currency and has an expiry. Account, catalogue and
placement requests enforce account API access and the configured source-IP
allowlist. The isolated status reader verifies the JWT and tenant/client order
ownership without consulting live account/token/IP records on every read.
Disabling or deleting a token therefore does not revoke its own-order status
reads before that JWT expires.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/account` | Account, token-currency balance and capabilities |
| `GET` | `/products` | Categories and products |
| `GET` | `/products?product_id=...` | One product by numeric ID or UUID |
| `POST` | `/order` | Create paid orders |
| `GET` | `/order?order_uuid=...` | Compatible single-order status response |
| `POST` | `/order_query` | Bounded bulk status or separate reference acknowledgement lookup |

`POST /order` may debit the reseller wallet. There is no dry-run mode.
`POST /order_query` is a read operation and never places an order.

## Configure the examples

Use PHP 8.1+ with cURL, or Node.js 18+ with built-in `fetch`:

```bash
export DHRU_RESELLER_BASE_URL='https://store.example/api/reseller/v1'
export DHRU_RESELLER_TOKEN='replace-with-api-token'
```

The examples do not automatically load `.env`. Export variables through your
shell or secret manager. Reads default to a 30-second timeout; paid placement
defaults to 300 seconds. `DHRU_RESELLER_TIMEOUT_SECONDS` optionally overrides
this with an integer from 1–900. A placement timeout is an unknown outcome,
not permission to send another paid order.

```bash
php examples/php/examples/get-account-info.php
node examples/nodejs/examples/get-account-info.js
php examples/php/examples/get-products.php
node examples/nodejs/examples/get-products.js
```

Set `DHRU_PRODUCT_ID` to retrieve one product. Product IDs are the numeric keys
under `data.products`; a complete product record also contains `product_uuid`.
Build inputs from that product's returned `fields` schema.

## Discover status polling separately

An enabled workspace advertises this independent capability in `GET /account`:

```json
{
  "data": {
    "capabilities": {
      "order_status": {
        "version": 1,
        "mode": "polling",
        "path": "order_query",
        "lookup": "order_uuid",
        "max_items": 1000,
        "max_body_bytes": 262144,
        "max_response_bytes": 8388608,
        "unavailable_state": "unavailable"
      }
    }
  }
}
```

Do not infer polling support from `order_feedback`, `order_reference`, the
supplier name, or the presence of an order UUID. Cache capability discovery in
a long-running client; do not fetch `/account` before every status poll.
Use the Account example once at setup. The status examples require
`DHRU_STATUS_POLLING_READY=1` after that discovery and make **no account or
catalogue request** on their steady read path. The placement example may
discover before a paid request. Reconfirm setup when changing the base URL;
production applications should cache the full capability and its limits per
workspace.

## Place an order

Each top-level object selects one product; each object in `fields` creates one
order. This example omits the optional feedback URL:

```json
[
  {
    "product_id": 123,
    "fields": [
      {
        "IMEI": "490154203237518",
        "reference_id": "merchant-order-1001",
        "Quantity": 1
      }
    ]
  }
]
```

- `reference_id` is always required: 1–50 ASCII letters, digits or hyphens.
  Generate a unique value for each intended order and keep it for reconciliation.
- `feedback_url` is optional. When supplied, it must be a valid HTTPS callback
  URL. Never use the API token as a callback URL secret.
- `Quantity` defaults to `1`; a supplied value must be a positive whole number
  within the product's limits.
- Other required fields come from the product schema.
- A valid `product_uuid` can replace `product_id`; keep one identifier style
  throughout a multi-product request.

Without an `X-Dhru-Feedback-Mode` header, the request selects its workflow from
all order objects:

| Order fields in the request | Workflow |
| --- | --- |
| Every order supplies a feedback URL | Callback delivery |
| Every feedback URL is omitted or empty | Polling, only where `order_status` is ready |
| Some supply a URL and others omit it | HTTP `400`; split into separate requests |

An optional `X-Dhru-Feedback-Mode: callback` or `polling` header explicitly
selects the workflow for the whole request. Callback mode requires a URL for
every order. Polling mode requires the advertised polling capability and does
not deliver callbacks, even if URLs were included. Omitting the header is the
normal default; no special header is needed just to omit `feedback_url`.

The examples require deliberate order inputs:

```bash
export DHRU_PRODUCT_ID='123'
export DHRU_REFERENCE_ID='merchant-order-1001'
export DHRU_ORDER_FIELDS_JSON='{"IMEI":"490154203237518"}'
export DHRU_QUANTITY='1'              # optional
unset DHRU_FEEDBACK_URL DHRU_FEEDBACK_MODE

php examples/php/examples/place-new-order.php
# or
node examples/nodejs/examples/place-new-order.js
```

To receive callbacks instead, set the URL before placing the order:

```bash
export DHRU_FEEDBACK_URL='https://merchant.example/webhooks/dhru-order'
# DHRU_FEEDBACK_MODE is optional; callback or polling explicitly overrides auto selection.
```

The examples check polling availability before a no-URL or explicit polling
placement. They do not send the paid request when that check fails. A callback
placement can still be used with a workspace that does not advertise polling.

One product with one order returns one nested result group:

```json
{
  "status": "success",
  "message": "1 Order submitted",
  "code": 200,
  "data": [[{
    "order_uuid": "D25040311111228272516",
    "amount": 1.25,
    "currency_code": "USD",
    "reference_id": "merchant-order-1001"
  }]]
}
```

`amount` is the charged monetary total, not the quantity. An item may also
contain `note`. Placement limits are separate from status-read limits; follow
the workspace/supplier's placement limits and HTTP `429` retry timing.

If placement times out or its response is lost/invalid, the server may already
have accepted and charged it. Keep the original reference, workflow and
callback URL. Reconcile the accepted order UUID or workspace order history
before any further purchase. A unique `reference_id` alone is not a blanket
idempotency or automatic-retry guarantee.

`order_reference` is a separate negotiated acknowledgement-recovery feature.
Where supported for your client, `POST /order_query` with
`lookup: "reference_id"` resolves accepted UUID/identity metadata; it does not
return final result codes. Follow that capability's reference/header contract.
Do not repeatedly use reference lookup as status polling, or automatically
repurchase when it returns no acknowledgement.

## Receive final feedback

When callback delivery was selected, Fusion Pro POSTs JSON to `feedback_url`
once an order becomes `success` or `rejected`:

```json
{
  "reference_id": "merchant-order-1001",
  "order_id": "D25040311111228272516",
  "status": "success",
  "replay": "UHJvY2VzcyBjb21wbGV0ZWQ="
}
```

`order_id` is the supplier's `order_uuid`. Callback `replay` is base64-encoded;
decode it as untrusted text/data. Persist events idempotently by
`order_id`/`reference_id` and return HTTP `200` promptly. The payload does not
carry a general cryptographic signature. Authenticate your receiver and verify
the final state through an authenticated status read where supported before
releasing goods, codes, credits or other value.

The existing minimal receivers validate and acknowledge sample payloads; they
do not implement durable storage or business settlement:

```bash
php -S 127.0.0.1:8080 examples/php/examples/receive-order-feedback.php
PORT=8080 node examples/nodejs/examples/receive-order-feedback.js
```

These listeners are for local development. The actual callback URL must be
publicly reachable over HTTPS. Do not log its credentials or full customer
order fields.

## Read order status

Discover the advertised `order_status` capability once at setup, then configure
the examples below. They send only the direct status request, so a cron loop
does not repeatedly reach `/account` or the primary database:

```bash
# Only after Account confirmed the version1 capability and limits above for this base URL:
export DHRU_STATUS_POLLING_READY='1'
export DHRU_ORDER_UUID='D25040311111228272516'
php examples/php/examples/get-order-details.php
node examples/nodejs/examples/get-order-details.js
```

A single `GET /order?order_uuid=...` preserves the compatible response:

```json
{
  "status": "success",
  "message": "Order Details",
  "code": 200,
  "data": {
    "quantity": 1,
    "replay": "Process completed",
    "status": "success",
    "date_completed": "2025-04-03 11:25:35",
    "date": "2025-04-03 11:11:12"
  }
}
```

Set `DHRU_ORDER_UUID` to comma-separated IDs for the examples to use the modern
bulk endpoint instead:

```json
{
  "schema": 1,
  "lookup": "order_uuid",
  "ids": ["D25040311111228272516", "missing-order-1002"]
}
```

Send this JSON with `POST /order_query`. A successful response has
`data.schema: 1`, `data.lookup: "order_uuid"`, numeric `data.client_id`, and
`data.items` keyed by the requested IDs. A found item includes `state: "found"`,
its order/reference/product identity, quantity, input hash, payment/status,
dates and plain-text `replay`. Unlike callback feedback, status-read `replay`
is **not** base64-encoded. Missing, unavailable or expired projections use:

```json
{"state":"unavailable","order_uuid":"missing-order-1002"}
```

Supported order statuses are `new`, `pre-checking`, `accepted`, `in-process`,
`pending`, `verify`, `success` and `rejected`. `state: "unavailable"` is not a
supplier rejection and does not prove that an order was never accepted. Do not
refund, reset or repurchase automatically because of it. A single unavailable
lookup returns HTTP `503` / `ORDER_RESULT_UNAVAILABLE` with retry timing; a bulk
lookup can return HTTP `200` containing unavailable items.

Status-read limits are up to **1,000 distinct IDs**, **256 KiB request JSON**
and **8 MiB response JSON**. Use smaller batches if a result set exceeds the
response limit. The reader's default rate budget is 60 requests per 60 seconds
per customer and serving location; multiple tokens for that customer share
the location's budget. Honor HTTP `429` / `STATUS_RATE_LIMITED` and
`Retry-After`. Do not spin on failures. HTTP `413` means reduce the batch size.

Pending results have no terminal-retention expiry. Success/rejected result
projections are retained for seven days after the terminal change; polling
does not extend that boundary. Projection cleanup does not delete the
provider's original order history. Unavailable/expired reads do not fall back
to the primary order database, and must never trigger an automatic purchase.

## Error handling

Check HTTP status, JSON `status`/`code`, and each order/item outcome. A 2xx HTTP
response alone does not prove success; some validation errors on existing
hosts use HTTP/code `201` with `status: "error"`.

Authentication failures can return `401`/`402`; invalid requests `400`, large
status requests/responses `413`, rate limits `429`, and temporarily unavailable
results/services `503`. The examples expose `Retry-After` on `429`/`503` and do
not retry a paid placement. A read-only `POST /order_query` transport failure
is not an unknown paid-order outcome.

## Postman

Import [the collection](postman/Dhru_Fusion_Pro_Reseller_API.postman_collection.json).
Set `base_url`, a sensitive local `bearer_token`, and your product/reference/
field variables. `feedback_url` and `feedback_mode` default to empty. Run
**Account** to discover and cache polling availability before no-URL placement
or status reads; discovery is tied to the configured base URL.

**Place order** sends a real paid order only after `confirm_paid_order=YES`.
Its script resets confirmation to `NO` and clears the used `reference_id` after
building the payload. A missing/empty feedback URL is omitted from that
payload; an optional explicit mode adds its header. Polling selections are
skipped if capability discovery has not succeeded. Use `order_uuid` for one
status read or `order_uuids_json` for the bounded bulk reader. An unavailable
item is never a successful delivery or permission to reorder.

The exported token stays blank. Never export your actual token or customer
order data with the collection.

## Local checks

With PHP/cURL and Node.js installed, run `node --test tests/examples.test.js`.
The suite uses a loopback fake API only; it never contacts a workspace or
creates a paid order. It checks optional feedback selection, capability gates,
direct status reads, retry timing and Postman paid-request safeguards.

## License

MIT.
