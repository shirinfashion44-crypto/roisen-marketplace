# Roisen Marketplace — Production (Real, Working, Not Demo)

Amazon-style multi-vendor marketplace for RoisenBD, built directly (not Lovable).
Zero npm dependencies: Node.js ≥22.5 built-ins only (`node:http`, `node:sqlite`, `node:crypto`).

## What is real here
- **Real accounts**: customer + seller registration, scrypt-hashed passwords, server sessions (HttpOnly cookie), role guards on every API route. Sellers only see their own products/suborders; customers only their own orders (tested).
- **Real database**: SQLite file (`data/roisen.db`) with users, sellers, 30 categories (Roisen's existing 8 first: Honey, Oil & Ghee, Dates, Spices, Nuts & Seeds, Beverage, Rice, Flours & Lentils + 22 Amazon-style), products, orders, seller suborders, commissions, wallets/ledger, referral rewards, withdrawals, support chat, ad campaigns/wallets, coupons, reviews, wishlist, addresses, notifications, audit logs, settings.
- **Real images**: every seed product/category has an image file in `public/images/`; sellers/admin upload real jpg/png/webp photos (≤3MB) in the Add Product form, stored in `uploads/` and served at `/uploads/…`. Seed photos are committed as base64 text (`public/images/photos/*.jpg.b64`); `server.js` decodes any missing `.jpg` from its `.b64` sibling on startup, so a fresh deploy (e.g. Render) restores all 42 photos automatically.
- **Real money math (server-side only)**: totals, coupon discount, delivery (Dhaka ৳90 / outside ৳130), 20% Roisen commission per seller suborder, seller net, referral tiers (≤৳1,000→৳20, ≤৳2,000→৳50, ≤৳5,000→৳100, admin-configurable), wallet credit on delivery, withdrawal only from available balance, CPC/CPM ad charging from ad wallet.
- **Flows**: guest + logged-in checkout, multi-vendor cart split into suborders, seller approval, product approval before going live, order status flow, support chat seller/customer ↔ Super Admin inbox, Sponsored Ads with admin approval, reports, audit log.
- **Admin panel** keeps the existing sections (Customise theme, Dashboard, Products, Product Offer Manager, Orders, Categories, Coupons, Reviews, Blog, Store/Payment/SEO & Tracking, Email & Password) plus Seller Applications, Product Approvals, Commissions, Referral, Withdrawals, Ad Management, Support & Live Chat, Reports.

## Run locally
```bash
node server.js          # http://localhost:3000
node test.js            # 55 end-to-end tests (temp DB, full flow)
```
Routes: `/` shop · `/sellercentral` Seller Central · `/admin` Super Admin · `/account` customer account

First run creates the admin from env: `ADMIN_EMAIL` (default `admin@roisenbd.com`) and
`ADMIN_PASSWORD` (default `<set-a-strong-password>`). **Log in and change the password immediately**
(Admin → Email & Password), or set a strong `ADMIN_PASSWORD` before first run.

Seed catalog: Roisen Official food products + sample seller stores/products across the new
categories so the shop is not empty on day one. Edit/delete them anytime in Admin → Products.

## Deploy to a public live URL (needs YOUR hosting account)
This code is production-working, but a public URL requires a hosting account + domain in
your name. `roisenbd.lovable.app` is Lovable's subdomain — it cannot host this code.
Buy/own a domain (e.g. `roisenbd.com`) and pick one:

### Option A — Render (easiest, render.yaml included)
1. Push this folder to a GitHub repo.
2. Render → New → Blueprint → select repo (uses `render.yaml`, persistent disk at `/var/data` for DB + uploads).
3. Set `ADMIN_PASSWORD` env var to a strong password when prompted.
4. Deploy → you get `https://roisen-marketplace.onrender.com`.
5. Render → Settings → Custom Domains → add your domain, update DNS as shown.

### Option B — Railway
1. New Project → Deploy from GitHub repo. Start command `node server.js`.
2. Add a Volume mounted at `/var/data`; set `DB_PATH=/var/data/roisen.db`, `UPLOAD_DIR=/var/data/uploads`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`.
3. Settings → Networking → custom domain.

### Option C — VPS (any Ubuntu server)
```bash
# install Node 24, copy this folder, then:
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='strong-password' node server.js
# keep it running with pm2 or systemd; put Nginx/Caddy in front for HTTPS + your domain
```
Docker also works: `docker build -t roisen . && docker run -p 3000:3000 -v roisen-data:/app/data -v roisen-uploads:/app/uploads -e ADMIN_PASSWORD='strong' roisen`

**Important:** DB + uploads must be on a persistent disk/volume, otherwise accounts/orders/photos are lost on redeploy. Back up `roisen.db` regularly.

## Payments — honest status
- **Working now**: Cash on Delivery; bKash/Nagad/Rocket by customer sending money and entering
  Transaction ID at checkout; admin verifies TrxID before dispatch (same for ad-wallet top-ups).
- **Needs your merchant credentials**: automatic bKash/Nagad payment gateway with webhook
  verification. That requires a bKash/Nagad merchant account in your business name; once you
  have the API keys, they go in server env vars (never in the browser) and the checkout
  callback is added server-side. Do not share gateway secrets in chat.

## Security notes
- Passwords scrypt-hashed with per-user salt; session tokens stored hashed; HttpOnly cookies.
- All prices/totals/commission/referral/ad charges computed on the server; client prices ignored.
- Uploads validated by mime type + 3MB size. Put the site behind HTTPS (hosting does this).
- Before heavy traffic: move SQLite → PostgreSQL/Supabase using `../supabase/schema.sql`,
  add email/SMS OTP + password reset, and rate limiting. The API shape is ready for that.
