# Hela Loan

Marketing site + application form + M-Pesa STK Push (Till) backend.

```
public/                 The website (the only folder that is ever published)
server/core/            Backend logic. Plain Node, no framework. Same code on any host.
server/index.js         Standalone Node server (website + API). For HostAfrica / VPS.
server/adapters/        Thin bridge for Netlify Functions
netlify/functions/      Netlify entry points (apply, status, stk-callback, admin-applications)
tests/                  `npm test` - payment logic tested against a fake Safaricom
.env                    Your secrets (git-ignored). See .env.example
```

## How a payment works

1. The customer fills in the form. The browser sends it to `POST /api/apply`.
2. The server validates everything, recomputes the fee, and sends an **STK Push** to their phone
   (Till: `CustomerBuyGoodsOnline`, `PartyB` = your Till number).
3. The customer enters their PIN. Safaricom calls the **callback URL**.
4. The server double-checks the result with Safaricom (**STK Query**) before marking the application paid.
5. The browser polls `GET /api/status` and shows paid / failed.

Fee: KSh 100 at KSh 10,000, rising evenly to a KSh 199 cap at KSh 100,000.
The fee formula lives in two places that must match: `server/core/fee.js` and `feeFor()` in
`public/templatemo-catalyst-script.js`. The server's version is the one that is charged.

## Viewing applications

```
curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" https://YOUR-SITE/api/admin/applications
curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" "https://YOUR-SITE/api/admin/applications?status=all"
```
`status` can be `paid` (default), `pending_payment`, `failed`, `review` or `all`.
`review` means Safaricom reported a different amount than expected. Check those by hand.

## Run locally

```
cp .env.example .env     # fill it in. Use MPESA_ENV=sandbox for testing
npm start                # http://localhost:3000
npm test
```
Safaricom must be able to reach your callback URL, so for real local payments use a tunnel
(ngrok / `netlify dev --live`) and put that address in `MPESA_CALLBACK_URL`.

## Deploy on Netlify

1. Push to Git, then Netlify -> Add new site -> Import from Git. `netlify.toml` already sets
   publish = `public` and the functions folder, so leave the build settings alone.
2. Site configuration -> Environment variables: add every variable from `.env.example`
   (mark the key, secret, passkey and `ADMIN_TOKEN` as secret). **Redeploy** afterwards.
3. `MPESA_CALLBACK_URL` = `https://YOUR-SITE.netlify.app/.netlify/functions/stk-callback`
4. Never drag-and-drop the project root onto Netlify Drop. Only `public/` is safe to publish by hand.

Applications are stored in Netlify Blobs automatically.

## Deploy on HostAfrica (or any Node host)

HostAfrica shared hosting normally offers **cPanel -> Setup Node.js App**. Use a plan/VPS that has it.

1. Upload the project (everything except `.env` and `node_modules`).
2. In Setup Node.js App: Node 20 or newer, application root = the project folder,
   startup file = `server/index.js`.
3. Add the same environment variables from `.env.example` in that screen (or place a `.env`
   file in the application root, outside `public/`).
4. Set `MPESA_CALLBACK_URL` to `https://helaloan.co.ke/api/stk-callback`
   (the old `/.netlify/functions/stk-callback` path also works, so nothing breaks during the move).
5. Applications are saved as files in `./data` (or `DATA_DIR`). Back that folder up regularly.
   It is outside `public/`, so it is never served to visitors.

The same `server/core` code runs in both places. Nothing is Netlify-specific except the thin
wrappers in `netlify/functions/`.

## SMS to applicants (Onfon Media)

When a payment is confirmed the applicant gets a text. Wording is `SMS_MESSAGE_PAID`, the sender is
`ONFON_SENDER_ID`, and all Onfon-specific code is in `server/core/sms.js`. See `.env.example` for the
two credential options (API key + client ID, or API username + password).

- A failed SMS never affects the payment. It shows as `"sms": "failed"` in the admin list and in the function log.
- Each application is texted at most once, even if Safaricom repeats its callback.
- Netlify: if its secrets scanner blocks a deploy, add the harmless names to `SECRETS_SCAN_OMIT_KEYS`:
  `ONFON_SENDER_ID,ONFON_API_URL,ONFON_BASE_URL,ONFON_MODE,SMS_ENABLED,SMS_MESSAGE_PAID`
  (never the API key, client ID, username or password).

## Before going live

- Do the first real payment yourself (the fee is KSh 100 minimum) and confirm the money lands in the Till.
- Confirm with Safaricom that the Paybill credentials may be used for Till (Buy Goods) STK pushes.
- Applications are only stored, not emailed. Check `/api/admin/applications` or ask for email alerts to be added.
