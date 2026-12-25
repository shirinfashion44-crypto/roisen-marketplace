'use strict';
/* End-to-end test: starts server on temp DB/port, runs full marketplace flow over HTTP with cookies. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3217;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roisen-test-'));
const env = { ...process.env, PORT: String(PORT), DB_PATH: path.join(tmp, 'test.db'), UPLOAD_DIR: path.join(tmp, 'uploads'), ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'AdminTest123!' };
const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let passed = 0, failed = 0;
function check(name, cond, extra) { if (cond) { passed++; console.log('PASS', name); } else { failed++; console.log('FAIL', name, extra ?? ''); } }
function client() {
  let cookie = '';
  return async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/health`); if (r.ok) break; } catch {} await sleep(200); }
    const pub = client(), customer = client(), seller = client(), seller2 = client(), admin = client(), guest = client();

    const cats = await pub('GET', '/api/categories');
    check('categories = 30', cats.data.categories.length === 30, cats.data.categories.length);
    check('existing Roisen 8 first', cats.data.categories.slice(0, 8).map(c => c.name).join('|') === 'Honey|Oil & Ghee|Dates|Spices|Nuts & Seeds|Beverage|Rice|Flours & Lentils');
    check('amazon categories added', cats.data.categories.some(c => c.name === 'Electronics') && cats.data.categories.some(c => c.name === 'Fashion — Women'));

    const products = await pub('GET', '/api/products');
    const photoRes = products.data.products[0] ? await fetch(`http://127.0.0.1:${PORT}${products.data.products[0].image_url}`) : null;
    check('seed products live with real photos served', products.data.products.length >= 42 && products.data.products.every(p => p.image_url && p.image_url.startsWith('/images/photos/') && p.image_url.endsWith('.jpg')) && photoRes && photoRes.ok && (photoRes.headers.get('content-type') || '').includes('image/jpeg'), products.data.products.length);
    const honey = products.data.products.find(p => p.title.includes('Sundarban Honey'));
    const earbuds = products.data.products.find(p => p.title.includes('Earbuds'));
    check('roisen + seller products present', !!honey && !!earbuds && honey.store_name !== earbuds.store_name);

    let r = await customer('POST', '/api/auth/register', { name: 'Test Customer', email: 'customer@test.local', phone: '01700000000', password: 'secret123' });
    check('customer register + session', r.status === 201 && !!r.data.user.referral_code, JSON.stringify(r.data));
    const refCode = r.data.user.referral_code;
    r = await customer('GET', '/api/auth/me');
    check('customer session persists (me)', r.data.user && r.data.user.email === 'customer@test.local');
    r = await pub('POST', '/api/auth/register', { name: 'Dup', email: 'customer@test.local', password: 'secret123' });
    check('duplicate email rejected', r.status === 409);

    r = await seller('POST', '/api/auth/register-seller', { name: 'Test Seller', email: 'seller@test.local', phone: '01800000000', password: 'secret123', business_name: 'Test Store BD', payout_method: 'bKash', payout_number: '01800000000' });
    check('seller register -> pending', r.status === 201 && r.data.seller_status === 'pending', JSON.stringify(r.data));
    const electronics = cats.data.categories.find(c => c.name === 'Electronics');
    r = await seller('POST', '/api/seller/products', { title: 'Blocked Product', category_id: electronics.id, price: 1000, stock: 5 });
    check('pending seller cannot list product', r.status === 403, r.status);

    r = await admin('POST', '/api/auth/login', { email: 'admin@test.local', password: 'AdminTest123!' });
    check('admin login', r.status === 200 && r.data.user.role === 'admin');
    const sellers = await admin('GET', '/api/admin/sellers');
    const testSeller = sellers.data.sellers.find(s => s.business_name === 'Test Store BD');
    check('admin sees seller application', !!testSeller && testSeller.status === 'pending');
    r = await admin('POST', `/api/admin/sellers/${testSeller.id}/status`, { status: 'approved' });
    check('admin approves seller', r.status === 200);

    // image upload (1x1 png)
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    r = await seller('POST', '/api/upload', { mime: 'image/png', data_base64: png });
    check('seller image upload', r.status === 201 && r.data.url.startsWith('/uploads/'), JSON.stringify(r.data));
    const imgRes = await fetch(`http://127.0.0.1:${PORT}${r.data.url}`);
    check('uploaded image served', imgRes.status === 200);
    const uploadedUrl = r.data.url;
    r = await customer('POST', '/api/upload', { mime: 'image/png', data_base64: png });
    check('customer upload forbidden', r.status === 403);

    r = await seller('POST', '/api/seller/products', { title: 'Test Smart Lamp', category_id: electronics.id, description: 'Lamp', price: 2000, sale_price: 1600, stock: 10, image_url: uploadedUrl });
    check('seller adds product -> pending', r.status === 201 && r.data.status === 'pending', JSON.stringify(r.data));
    const lampId = r.data.id;
    let pubList = await pub('GET', '/api/products?q=' + encodeURIComponent('Test Smart Lamp'));
    check('pending product NOT public', pubList.data.products.length === 0);
    r = await admin('POST', `/api/admin/products/${lampId}/status`, { status: 'approved' });
    check('admin approves product', r.status === 200);
    pubList = await pub('GET', '/api/products?q=' + encodeURIComponent('Test Smart Lamp'));
    check('approved product live with uploaded image', pubList.data.products.length === 1 && pubList.data.products[0].image_url === uploadedUrl);

    // guest order with referral
    r = await guest('POST', '/api/orders', { items: [{ product_id: honey.id, qty: 1 }], customer_name: 'Guest Buyer', phone: '01900000000', address: 'Dhaka', area: 'inside_dhaka', payment_method: 'COD', referral_code: refCode });
    check('guest checkout works', r.status === 201, JSON.stringify(r.data));
    check('guest total = price + 90 delivery', r.data.order.total === (honey.sale_price || honey.price) + 90, JSON.stringify(r.data.order));
    check('referral reward pending (<=1000 -> 20)', r.data.referral_reward_pending === 20, r.data.referral_reward_pending);
    const guestOrderId = r.data.order.id;

    // logged-in multi-vendor order: Roisen honey + Dhaka Gadgets earbuds + coupon
    r = await customer('POST', '/api/orders', { items: [{ product_id: honey.id, qty: 1 }, { product_id: earbuds.id, qty: 1 }], customer_name: 'Test Customer', phone: '01700000000', address: 'Uttara, Dhaka', area: 'outside_dhaka', payment_method: 'bKash', txn_id: 'TESTTXN1', coupon_code: 'ROISEN10' });
    check('multi-vendor order placed', r.status === 201, JSON.stringify(r.data));
    check('order splits into 2 suborders', r.data.suborders.length === 2, JSON.stringify(r.data.suborders));
    const subtotal = (honey.sale_price || honey.price) + (earbuds.sale_price || earbuds.price);
    const discount = Math.round(subtotal * 0.10);
    check('server totals: subtotal/discount/delivery/total', r.data.order.subtotal === subtotal && r.data.order.discount === discount && r.data.order.delivery_charge === 130 && r.data.order.total === subtotal - discount + 130, JSON.stringify(r.data.order));
    for (const s of r.data.suborders) {
      check(`commission 20% suborder ${s.id}`, s.commission === Math.round(s.subtotal * 0.20) && s.seller_net === s.subtotal - s.commission, JSON.stringify(s));
    }
    r = await customer('GET', '/api/my/orders');
    check('customer sees own orders', r.data.orders.length === 1 && r.data.orders[0].suborders.length === 2);

    // seller isolation: other seller cannot touch suborders that are not theirs
    await seller2('POST', '/api/auth/register-seller', { name: 'Other', email: 'other@test.local', password: 'secret123', business_name: 'Other Store' });
    const lampOrder = await guest('POST', '/api/orders', { items: [{ product_id: lampId, qty: 2 }], customer_name: 'Lamp Buyer', phone: '01600000000', address: 'Chattogram', area: 'outside_dhaka', payment_method: 'COD' });
    const lampSub = lampOrder.data.suborders[0];
    check('lamp suborder commission math (3200 -> 640/2560)', lampSub.subtotal === 3200 && lampSub.commission === 640 && lampSub.seller_net === 2560, JSON.stringify(lampSub));
    r = await seller2('POST', `/api/seller/suborders/${lampSub.id}/status`, { status: 'delivered' });
    check("other seller cannot access seller's suborder", r.status === 404, r.status);
    r = await seller2('GET', '/api/seller/suborders');
    check('other seller sees zero suborders', r.data.suborders.length === 0);

    // deliver lamp order -> seller wallet credited
    r = await seller('POST', `/api/seller/suborders/${lampSub.id}/status`, { status: 'delivered' });
    check('seller marks delivered', r.status === 200);
    r = await seller('GET', '/api/seller/earnings');
    check('seller wallet credited seller_net 2560', r.data.wallet_balance === 2560, r.data.wallet_balance);
    r = await seller('POST', '/api/seller/withdrawals', { amount: 99999, method: 'bKash', number: '01800000000' });
    check('withdrawal over balance rejected', r.status === 400);
    r = await seller('POST', '/api/seller/withdrawals', { amount: 1000, method: 'bKash', number: '01800000000' });
    check('withdrawal request created', r.status === 201);
    const wdId = r.data.id;
    r = await admin('POST', `/api/admin/withdrawals/${wdId}/status`, { status: 'paid' });
    check('admin marks withdrawal paid', r.status === 200);
    r = await seller('GET', '/api/seller/earnings');
    check('wallet debited after payout (1560)', r.data.wallet_balance === 1560, r.data.wallet_balance);

    // referral approval via delivering guest order suborder (admin)
    const adminOrders = await admin('GET', '/api/admin/orders');
    const gOrder = adminOrders.data.orders.find(o => o.id === guestOrderId);
    r = await admin('POST', `/api/admin/suborders/${gOrder.suborders[0].id}/status`, { status: 'delivered' });
    check('admin delivers guest suborder', r.status === 200);
    r = await customer('GET', '/api/my/wallet');
    check('referral reward approved + credited 20', r.data.balance === 20 && r.data.referral_rewards[0].status === 'approved', JSON.stringify(r.data));

    // support chat seller -> admin -> reply
    r = await seller('POST', '/api/support', { body: 'Hello Roisen, need help with payout' });
    check('seller sends support message', r.status === 201);
    r = await admin('GET', '/api/support');
    const conv = r.data.conversations.find(c => c.user && c.user.email === 'seller@test.local');
    check('message appears in admin inbox', !!conv && conv.unread >= 1, JSON.stringify(r.data.conversations));
    r = await admin('POST', '/api/support', { conversation_key: conv.conversation_key, body: 'Hello! Payout is processed.' });
    check('admin replies', r.status === 201);
    r = await seller('GET', '/api/support');
    check('seller sees admin reply', r.data.messages.some(m => m.body.includes('Payout is processed')));

    // ads: topup -> admin approve -> campaign -> admin approve -> sponsored -> click charges CPC
    r = await seller('POST', '/api/seller/ad-wallet/topup', { amount: 500, method: 'bKash', txn_id: 'ADTXN1' });
    check('ad topup submitted', r.status === 201);
    const topupId = r.data.id;
    r = await admin('POST', `/api/admin/ad-topups/${topupId}/status`, { status: 'approved' });
    check('admin approves ad topup', r.status === 200);
    r = await seller('POST', '/api/seller/ads', { product_id: lampId, name: 'Lamp Launch', placement: 'search', bid_type: 'CPC', bid: 15, daily_budget: 200 });
    check('campaign created pending', r.status === 201 && r.data.status === 'pending');
    const campId = r.data.id;
    r = await pub('GET', '/api/sponsored');
    check('pending campaign not sponsored', !r.data.sponsored.some(a => a.ad_id === campId));
    r = await admin('POST', `/api/admin/ads/${campId}/status`, { status: 'active' });
    check('admin activates campaign', r.status === 200);
    r = await pub('GET', '/api/sponsored');
    check('active campaign in sponsored row', r.data.sponsored.some(a => a.ad_id === campId && a.sponsored));
    r = await pub('POST', `/api/ads/${campId}/click`, {});
    check('ad click charges CPC 15', r.data.charged === 15, JSON.stringify(r.data));
    r = await seller('GET', '/api/seller/ads');
    check('ad wallet debited (500-15=485), clicks counted', r.data.ad_balance === 485 && r.data.campaigns[0].clicks === 1, JSON.stringify(r.data));

    // auth guards
    r = await pub('GET', '/api/admin/dashboard');
    check('public cannot access admin', r.status === 403);
    r = await customer('GET', '/api/seller/dashboard');
    check('customer cannot access seller central API', r.status === 403);
    const home = await fetch(`http://127.0.0.1:${PORT}/sellercentral`);
    check('/sellercentral route serves app', home.status === 200 && (await home.text()).includes('Roisen'));

    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  } catch (e) {
    console.error('TEST ERROR', e); process.exitCode = 1;
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
