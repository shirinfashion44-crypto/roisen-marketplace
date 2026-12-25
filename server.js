'use strict';
/* Roisen Marketplace — production server. Zero dependencies: node:http + node:sqlite + node:crypto */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PORT = parseInt(process.env.PORT || '3000', 10);
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'roisen.db');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(ROOT, 'uploads');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* Seed photos are also stored as base64 text (`<name>.jpg.b64`) so the code can be
   pushed through text-only tooling; on startup, materialize any missing .jpg from
   its .b64 sibling before seeding/photoUrl checks run. Local .jpg files are kept. */
(function materializeSeedPhotos() {
  const dir = path.join(ROOT, 'public', 'images', 'photos');
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  let restored = 0;
  for (const name of names) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*\.jpg\.b64$/.test(name)) continue;
    const target = path.join(dir, name.slice(0, -4));
    if (path.dirname(target) !== dir || fs.existsSync(target)) continue;
    try {
      const buf = Buffer.from(fs.readFileSync(path.join(dir, name), 'utf8').replace(/\s+/g, ''), 'base64');
      if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('not a JPEG');
      fs.writeFileSync(target, buf);
      restored++;
    } catch (e) { console.error('[seed-photos]', name, e.message); }
  }
  if (restored) console.log(`[seed-photos] restored ${restored} product photo(s) from .jpg.b64`);
})();

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,phone TEXT,password_hash TEXT NOT NULL,salt TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'customer',referral_code TEXT UNIQUE,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),token_hash TEXT UNIQUE NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS seller_profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER UNIQUE NOT NULL REFERENCES users(id),business_name TEXT NOT NULL,address TEXT,status TEXT NOT NULL DEFAULT 'pending',payout_method TEXT,payout_number TEXT,payout_name TEXT,logo_url TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE NOT NULL,slug TEXT UNIQUE NOT NULL,subcategories TEXT DEFAULT '[]',image_url TEXT,sort_order INTEGER DEFAULT 0,is_existing INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT,seller_id INTEGER NOT NULL REFERENCES seller_profiles(id),category_id INTEGER NOT NULL REFERENCES categories(id),title TEXT NOT NULL,description TEXT,brand TEXT,sku TEXT,price INTEGER NOT NULL,sale_price INTEGER,stock INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending',image_url TEXT,rating REAL DEFAULT 0,review_count INTEGER DEFAULT 0,sold_count INTEGER DEFAULT 0,views INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER REFERENCES users(id),customer_name TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,area TEXT NOT NULL,payment_method TEXT NOT NULL,txn_id TEXT,coupon_code TEXT,referral_code TEXT,subtotal INTEGER NOT NULL,discount INTEGER DEFAULT 0,delivery_charge INTEGER NOT NULL,total INTEGER NOT NULL,status TEXT DEFAULT 'pending',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS suborders(id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL REFERENCES orders(id),seller_id INTEGER NOT NULL REFERENCES seller_profiles(id),subtotal INTEGER NOT NULL,commission INTEGER NOT NULL,seller_net INTEGER NOT NULL,status TEXT DEFAULT 'new',settled INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL,suborder_id INTEGER NOT NULL,product_id INTEGER NOT NULL,title TEXT,price INTEGER NOT NULL,qty INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS coupons(id INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT UNIQUE NOT NULL,percent INTEGER NOT NULL DEFAULT 0,amount INTEGER NOT NULL DEFAULT 0,min_order INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS referral_rewards(id INTEGER PRIMARY KEY AUTOINCREMENT,referrer_id INTEGER NOT NULL,order_id INTEGER UNIQUE NOT NULL,amount INTEGER NOT NULL,status TEXT DEFAULT 'pending',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS wallet_transactions(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,type TEXT NOT NULL,amount INTEGER NOT NULL,reference TEXT,note TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS withdrawals(id INTEGER PRIMARY KEY AUTOINCREMENT,seller_id INTEGER NOT NULL,amount INTEGER NOT NULL,method TEXT,number TEXT,status TEXT DEFAULT 'pending',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS support_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,conversation_key TEXT NOT NULL,sender_id INTEGER NOT NULL,sender_role TEXT NOT NULL,body TEXT NOT NULL,is_read INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,title TEXT NOT NULL,body TEXT,is_read INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS ad_wallets(seller_id INTEGER PRIMARY KEY,balance INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS ad_wallet_transactions(id INTEGER PRIMARY KEY AUTOINCREMENT,seller_id INTEGER NOT NULL,type TEXT NOT NULL,amount INTEGER NOT NULL,method TEXT,txn_id TEXT,status TEXT DEFAULT 'pending',reference TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS ad_campaigns(id INTEGER PRIMARY KEY AUTOINCREMENT,seller_id INTEGER NOT NULL,product_id INTEGER NOT NULL,name TEXT NOT NULL,placement TEXT DEFAULT 'search',bid_type TEXT DEFAULT 'CPC',bid INTEGER NOT NULL,daily_budget INTEGER NOT NULL DEFAULT 100,spent INTEGER DEFAULT 0,impressions INTEGER DEFAULT 0,clicks INTEGER DEFAULT 0,status TEXT DEFAULT 'pending',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_id INTEGER,action TEXT NOT NULL,details TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wishlist(user_id INTEGER NOT NULL,product_id INTEGER NOT NULL,PRIMARY KEY(user_id,product_id));
CREATE TABLE IF NOT EXISTS addresses(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL,label TEXT,address TEXT NOT NULL,area TEXT,phone TEXT);
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,product_id INTEGER NOT NULL,user_id INTEGER,name TEXT,rating INTEGER NOT NULL,body TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS blog_posts(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,body TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);

/* ---------- helpers ---------- */
const now = () => new Date().toISOString();
const esc = s => String(s ?? '');
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 64).toString('hex'); }
function makeUser(name, email, phone, pw, role) {
  const salt = crypto.randomBytes(16).toString('hex');
  const ref = 'ROISEN' + crypto.randomInt(10000, 99999);
  const r = db.prepare('INSERT INTO users(name,email,phone,password_hash,salt,role,referral_code) VALUES(?,?,?,?,?,?,?)')
    .run(name, email.toLowerCase(), phone || '', hashPw(pw, salt), salt, role, ref);
  return Number(r.lastInsertRowid);
}
function setting(k, d) { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : d; }
function setSetting(k, v) { db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v)); }
function notify(userId, title, body) { if (userId) db.prepare('INSERT INTO notifications(user_id,title,body) VALUES(?,?,?)').run(userId, title, body || ''); }
function audit(actor, action, details) { db.prepare('INSERT INTO audit_logs(actor_id,action,details) VALUES(?,?,?)').run(actor || null, action, details || ''); }
function walletBalance(userId) { const r = db.prepare('SELECT COALESCE(SUM(amount),0) b FROM wallet_transactions WHERE user_id=?').get(userId); return r.b; }
function credit(userId, type, amount, ref, note) { db.prepare('INSERT INTO wallet_transactions(user_id,type,amount,reference,note) VALUES(?,?,?,?,?)').run(userId, type, amount, ref || '', note || ''); }
function referralTier(amount) {
  const tiers = JSON.parse(setting('referral_tiers', '[[1000,20],[2000,50],[5000,100]]'));
  for (const [max, reward] of tiers) if (amount <= max) return reward;
  return tiers.length ? tiers[tiers.length - 1][1] : 0;
}
function sellerOf(userId) { return db.prepare('SELECT * FROM seller_profiles WHERE user_id=?').get(userId); }
function publicUser(u) { return u ? { id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, referral_code: u.referral_code } : null; }

/* ---------- seed ---------- */
const CATEGORIES = [
  ['Honey', ['Raw Honey', 'Sundarban Honey', 'Honeycomb']], ['Oil & Ghee', ['Mustard Oil', 'Pure Ghee', 'Coconut Oil']],
  ['Dates', ['Ajwa Dates', 'Medjool Dates', 'Khejur']], ['Spices', ['Jhalmuri Masala', 'Turmeric', 'Chilli', 'Garam Masala']],
  ['Nuts & Seeds', ['Cashew', 'Almond', 'Honey Nuts', 'Chia Seeds']], ['Beverage', ['Tea', 'Coffee', 'Juice']],
  ['Rice', ['Basmati', 'Chinigura', 'Brown Rice']], ['Flours & Lentils', ['Atta', 'Maida', 'Dal', 'Besan']],
  ['Grocery & Gourmet Food', ['Snacks', 'Sauces', 'Breakfast']], ['Electronics', ['TV', 'Audio', 'Cameras', 'Smart Home']],
  ['Mobiles & Accessories', ['Smartphones', 'Cases', 'Chargers', 'Earbuds']], ['Computers & Laptops', ['Laptops', 'Monitors', 'Keyboards']],
  ['Home & Kitchen', ['Cookware', 'Storage', 'Decor']], ['Appliances', ['Fridge', 'Washing Machine', 'AC', 'Blender']],
  ['Fashion — Men', ['Shirt', 'Panjabi', 'T-Shirt', 'Jeans']], ['Fashion — Women', ['Saree', 'Salwar Kameez', 'Western', 'Hijab & Abaya']],
  ['Fashion — Kids', ['Boys', 'Girls', 'Baby Clothing']], ['Beauty & Personal Care', ['Skincare', 'Hair Care', 'Makeup']],
  ['Health & Wellness', ['Vitamins', 'Ayurvedic', 'Fitness Care']], ['Baby Products', ['Diapers', 'Baby Food', 'Strollers']],
  ['Toys & Games', ['Educational', 'Board Games', 'RC Toys']], ['Sports & Fitness', ['Gym', 'Cricket', 'Cycling']],
  ['Books & Stationery', ['Novels', 'Academic', 'Notebooks']], ['Bags, Shoes & Watches', ['Backpacks', 'Sneakers', 'Watches']],
  ['Jewellery', ['Gold Plated', 'Silver', 'Fashion Jewellery']], ['Automotive & Bike Accessories', ['Helmets', 'Car Care', 'Bike Parts']],
  ['Pet Supplies', ['Cat Food', 'Dog Food', 'Aquarium']], ['Office Products', ['Desk', 'Printer', 'Paper']],
  ['Tools & Home Improvement', ['Drills', 'Hand Tools', 'Paint']], ['Musical Instruments', ['Guitar', 'Keyboard', 'Harmonium']]
];
/* Real product/category photos (downloaded locally, see public/images/photos/SOURCES.md); SVG kept as fallback */
const PHOTO_SLUGS = ['honey-jar','raw-honey','mustard-oil','ghee','ajwa-dates','medjool-dates','masala-spices','turmeric','mixed-nuts','cashew','tea','rice','atta-flour','lentils-dal','earbuds','smartwatch','laptop','speaker','panjabi-kurta','saree','kids-tshirt','sneakers','cookware','blender','face-serum','dumbbell','baby-diapers','building-blocks','books','cat-food','helmet','drill','guitar','desk-organizer','necklace','coconut-oil','snacks','smartphone','headphones','men-shirt','water-bottle','hair-oil'];
const CAT_PHOTO = {'Honey':'honey-jar','Oil & Ghee':'ghee','Dates':'ajwa-dates','Spices':'masala-spices','Nuts & Seeds':'mixed-nuts','Beverage':'tea','Rice':'rice','Flours & Lentils':'lentils-dal','Grocery & Gourmet Food':'snacks','Electronics':'headphones','Mobiles & Accessories':'smartphone','Computers & Laptops':'laptop','Home & Kitchen':'cookware','Appliances':'blender','Fashion — Men':'men-shirt','Fashion — Women':'saree','Fashion — Kids':'kids-tshirt','Beauty & Personal Care':'face-serum','Health & Wellness':'coconut-oil','Baby Products':'baby-diapers','Toys & Games':'building-blocks','Sports & Fitness':'dumbbell','Books & Stationery':'books','Bags, Shoes & Watches':'sneakers','Jewellery':'necklace','Automotive & Bike Accessories':'helmet','Pet Supplies':'cat-food','Office Products':'desk-organizer','Tools & Home Improvement':'drill','Musical Instruments':'guitar'};
function photoUrl(slug, fallback) {
  return slug && fs.existsSync(path.join(ROOT, 'public', 'images', 'photos', slug + '.jpg')) ? `/images/photos/${slug}.jpg` : fallback;
}
function seed() {
  if (!db.prepare('SELECT COUNT(*) c FROM categories').get().c) {
    const ins = db.prepare('INSERT INTO categories(name,slug,subcategories,image_url,sort_order,is_existing) VALUES(?,?,?,?,?,?)');
    CATEGORIES.forEach(([name, subs], i) => ins.run(name, name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), JSON.stringify(subs), photoUrl(CAT_PHOTO[name], `/images/cat-${i + 1}.svg`), i + 1, i < 8 ? 1 : 0));
  }
  if (!setting('commission_percent')) { setSetting('commission_percent', '20'); setSetting('referral_tiers', '[[1000,20],[2000,50],[5000,100]]'); setSetting('store_name', 'Roisen'); setSetting('theme_primary', '#064e3b'); setSetting('theme_accent', '#f97316'); }
  if (!db.prepare("SELECT COUNT(*) c FROM coupons").get().c) {
    db.prepare("INSERT INTO coupons(code,percent,min_order) VALUES('ROISEN10',10,500),('WELCOME5',5,0)").run();
  }
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@roisenbd.com').toLowerCase();
  if (!db.prepare('SELECT id FROM users WHERE email=?').get(adminEmail)) {
    makeUser('Roisen Super Admin', adminEmail, '', process.env.ADMIN_PASSWORD || require('node:crypto').randomBytes(12).toString('base64url'), 'admin');
    console.log('[seed] Admin created:', adminEmail, process.env.ADMIN_PASSWORD ? '(password from ADMIN_PASSWORD env)' : '(random password generated — set ADMIN_PASSWORD env and restart with a fresh DB, or check account recovery)');
  }
  if (!db.prepare('SELECT COUNT(*) c FROM products').get().c) {
    const stores = [
      ['Roisen Official', 'store@roisenbd.com', 'Roisen Official Store'],
      ['Dhaka Gadgets', 'seller1@roisenbd.com', 'Dhaka Gadgets'],
      ['StyleBD Fashion', 'seller2@roisenbd.com', 'StyleBD Fashion'],
      ['HomeNest Living', 'seller3@roisenbd.com', 'HomeNest Living'],
      ['Kids & Care BD', 'seller4@roisenbd.com', 'Kids & Care BD']
    ];
    const sellerIds = stores.map(([name, email, biz]) => {
      let u = db.prepare('SELECT id FROM users WHERE email=?').get(email);
      const uid = u ? u.id : makeUser(name, email, '', crypto.randomBytes(12).toString('hex'), 'seller');
      let s = sellerOf(uid);
      if (!s) { const r = db.prepare("INSERT INTO seller_profiles(user_id,business_name,status,payout_method) VALUES(?,?,'approved','bKash')").run(uid, biz); s = { id: Number(r.lastInsertRowid) }; }
      db.prepare('INSERT OR IGNORE INTO ad_wallets(seller_id,balance) VALUES(?,500)').run(s.id);
      return s.id;
    });
    const cat = n => db.prepare('SELECT id FROM categories WHERE name=?').get(n).id;
    // [title, category, sellerIdx, price, sale, stock, rating, sold]
    const P = [
      ['Pure Sundarban Honey 500g', 'Honey', 0, 850, 720, 60, 4.9, 320], ['Raw Organic Honey 1kg', 'Honey', 0, 1550, 1350, 40, 4.8, 210],
      ['Cold-Pressed Mustard Oil 1L', 'Oil & Ghee', 0, 420, 380, 80, 4.8, 450], ['Pure Cow Ghee 500g', 'Oil & Ghee', 0, 950, 850, 35, 4.9, 180],
      ['Premium Ajwa Dates 500g', 'Dates', 0, 1200, 1050, 50, 4.9, 260], ['Medjool Dates 1kg', 'Dates', 0, 1450, null, 30, 4.7, 90],
      ['Jhalmuri Masala 500g', 'Spices', 0, 280, 240, 120, 4.9, 900], ['Organic Turmeric Powder 250g', 'Spices', 0, 220, 190, 90, 4.7, 300],
      ['Honey Mixed Nuts 400g', 'Nuts & Seeds', 0, 780, 690, 55, 4.8, 340], ['Premium Cashew Nuts 500g', 'Nuts & Seeds', 0, 1150, 990, 45, 4.8, 150],
      ['Sylhet Premium Tea 500g', 'Beverage', 0, 450, 399, 70, 4.7, 200], ['Chinigura Rice 5kg', 'Rice', 0, 980, 899, 40, 4.8, 170],
      ['Stone-Ground Atta 5kg', 'Flours & Lentils', 0, 520, 470, 65, 4.6, 140], ['Deshi Masoor Dal 1kg', 'Flours & Lentils', 0, 210, 185, 100, 4.7, 260],
      ['Wireless Bluetooth Earbuds', 'Mobiles & Accessories', 1, 2499, 1899, 80, 4.5, 520], ['Smart Watch Series 8', 'Electronics', 1, 5999, 4499, 40, 4.6, 230],
      ['15.6" Laptop i5 16GB RAM', 'Computers & Laptops', 1, 68500, 62900, 12, 4.7, 45], ['Portable Bluetooth Speaker', 'Electronics', 1, 3200, 2599, 60, 4.5, 310],
      ['Men Premium Panjabi', 'Fashion — Men', 2, 1850, 1450, 70, 4.6, 190], ['Women Jamdani Saree', 'Fashion — Women', 2, 4500, 3750, 25, 4.9, 85],
      ['Kids Cotton T-Shirt Pack', 'Fashion — Kids', 2, 899, 699, 110, 4.5, 240], ['Leather Sneakers', 'Bags, Shoes & Watches', 2, 3400, 2799, 50, 4.6, 130],
      ['Non-Stick Cookware Set 10pcs', 'Home & Kitchen', 3, 5200, 4299, 30, 4.7, 95], ['Electric Blender 2-in-1', 'Appliances', 3, 3850, 3199, 45, 4.6, 160],
      ['Vitamin C Face Serum', 'Beauty & Personal Care', 3, 1250, 999, 90, 4.5, 410], ['Adjustable Dumbbell 10kg', 'Sports & Fitness', 3, 4200, 3599, 28, 4.7, 70],
      ['Baby Diaper Pant 40pcs', 'Baby Products', 4, 1150, 999, 120, 4.8, 600], ['Educational Building Blocks', 'Toys & Games', 4, 1450, 1199, 75, 4.8, 220],
      ['Bengali Novel Collection', 'Books & Stationery', 4, 850, 720, 60, 4.9, 180], ['Cat Food Premium 1.5kg', 'Pet Supplies', 4, 1350, 1199, 55, 4.7, 290],
      ['Motorcycle Helmet DOT Certified', 'Automotive & Bike Accessories', 1, 2850, 2399, 35, 4.6, 110],
      ['Cordless Drill Machine', 'Tools & Home Improvement', 3, 4650, 3999, 22, 4.6, 60],
      ['Acoustic Guitar 38 inch', 'Musical Instruments', 4, 7800, 6900, 15, 4.8, 40],
      ['Office Desk Organizer', 'Office Products', 3, 950, 799, 85, 4.5, 150],
      ['Gold Plated Necklace Set', 'Jewellery', 2, 2950, 2450, 30, 4.7, 75],
      ['Organic Coconut Oil 500ml', 'Health & Wellness', 0, 560, 499, 75, 4.8, 330],
      ['Roasted Chanachur Snack Family Pack', 'Grocery & Gourmet Food', 0, 350, 299, 140, 4.6, 480],
      ['Android Smartphone 8GB RAM 128GB', 'Mobiles & Accessories', 1, 18999, 16499, 35, 4.6, 260],
      ['Over-Ear Wireless Headphones', 'Electronics', 1, 4500, 3499, 65, 4.7, 390],
      ['Men Cotton Formal Shirt', 'Fashion — Men', 2, 1650, 1299, 90, 4.5, 210],
      ['Stainless Steel Water Bottle 1L', 'Home & Kitchen', 3, 850, 699, 110, 4.7, 320],
      ['Herbal Hair Oil 200ml', 'Beauty & Personal Care', 3, 620, 499, 95, 4.6, 275]
    ];
    const ins = db.prepare("INSERT INTO products(seller_id,category_id,title,description,brand,price,sale_price,stock,status,image_url,rating,review_count,sold_count) VALUES(?,?,?,?,?,?,?,?, 'approved',?,?,?,?)");
    P.forEach((p, i) => ins.run(sellerIds[p[2]], cat(p[1]), p[0], `${p[0]} — quality checked by Roisen. Fast delivery all over Bangladesh, cash on delivery available.`, stores[p[2]][2], p[3], p[4], p[5], photoUrl(PHOTO_SLUGS[i], `/images/product-${i + 1}.svg`), p[6], Math.round(p[7] / 4), p[7]));
    db.prepare("INSERT INTO blog_posts(title,body) VALUES('Why pure honey matters','How to identify pure honey and why Roisen quality-checks every jar.'),('Seller Central is open','Independent sellers can now register, list products and sell across Bangladesh on Roisen.')").run();
    const rev = db.prepare('INSERT INTO reviews(product_id,name,rating,body) VALUES(?,?,?,?)');
    rev.run(1, 'Verified Buyer', 5, 'Pure taste, fast delivery.'); rev.run(7, 'Verified Buyer', 5, 'Best jhalmuri masala I have tried.');
  }
}
seed();

/* Upgrade older databases: swap seed SVG images for real photos where available */
try {
  for (const c of db.prepare('SELECT id,name,image_url FROM categories').all()) {
    const u = photoUrl(CAT_PHOTO[c.name], null);
    if (u && c.image_url !== u && String(c.image_url || '').startsWith('/images/cat-')) db.prepare('UPDATE categories SET image_url=? WHERE id=?').run(u, c.id);
  }
  const seedTitles = db.prepare("SELECT id,title,image_url FROM products WHERE image_url LIKE '/images/product-%.svg' ORDER BY id").all();
  for (const pr of seedTitles) {
    const m = String(pr.image_url).match(/product-(\d+)\.svg/);
    const u = m ? photoUrl(PHOTO_SLUGS[Number(m[1]) - 1], null) : null;
    if (u) db.prepare('UPDATE products SET image_url=? WHERE id=?').run(u, pr.id);
  }
} catch (e) { console.error('[photo-migrate]', e.message); }

/* ---------- HTTP plumbing ---------- */
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
function send(res, code, obj, headers) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json' }, headers || {}));
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '', size = 0;
    req.on('data', c => { size += c.length; if (size > 6 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); } data += c; });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
function sessionUser(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/sid=([a-f0-9]+)/);
  if (!m) return null;
  const hash = crypto.createHash('sha256').update(m[1]).digest('hex');
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash=? AND expires_at>?').get(hash, Date.now());
  if (!s) return null;
  return db.prepare('SELECT * FROM users WHERE id=?').get(s.user_id) || null;
}
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  db.prepare('INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(?,?,?)').run(userId, hash, Date.now() + 30 * 24 * 3600 * 1000);
  return { 'Set-Cookie': `sid=${token}; HttpOnly; Path=/; Max-Age=${30 * 24 * 3600}; SameSite=Lax` };
}
const productRow = p => p && ({ ...p, effective_price: p.sale_price || p.price, discount_percent: p.sale_price ? Math.round((1 - p.sale_price / p.price) * 100) : 0 });
const PRODUCT_SELECT = `SELECT p.*,c.name category_name,s.business_name store_name FROM products p JOIN categories c ON c.id=p.category_id JOIN seller_profiles s ON s.id=p.seller_id`;

async function api(req, res, url) {
  const method = req.method, path_ = url.pathname;
  const user = sessionUser(req);
  const body = (method === 'POST' || method === 'PATCH' || method === 'PUT') ? await readBody(req) : {};
  const need = role => { if (!user) { send(res, 401, { error: 'Login required' }); return false; } if (role && user.role !== role && user.role !== 'admin') { send(res, 403, { error: 'Forbidden' }); return false; } return true; };
  const adminOnly = () => { if (!user || user.role !== 'admin') { send(res, 403, { error: 'Admin only' }); return false; } return true; };
  let m;

  /* ---- auth ---- */
  if (path_ === '/api/auth/register' && method === 'POST') {
    const { name, email, phone, password } = body;
    if (!name || !email || !password || password.length < 6) return send(res, 400, { error: 'Name, email and password (min 6 chars) required' });
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email.toLowerCase())) return send(res, 409, { error: 'Email already registered' });
    const id = makeUser(name, email, phone, password, 'customer');
    return send(res, 201, { user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)) }, startSession(res, id));
  }
  if (path_ === '/api/auth/register-seller' && method === 'POST') {
    const { name, email, phone, password, business_name, address, payout_method, payout_number, payout_name } = body;
    if (!name || !email || !password || password.length < 6 || !business_name) return send(res, 400, { error: 'Name, email, password (min 6) and business name required' });
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email.toLowerCase())) return send(res, 409, { error: 'Email already registered' });
    const id = makeUser(name, email, phone, password, 'seller');
    const r = db.prepare("INSERT INTO seller_profiles(user_id,business_name,address,status,payout_method,payout_number,payout_name) VALUES(?,?,?,'pending',?,?,?)")
      .run(id, business_name, address || '', payout_method || 'bKash', payout_number || '', payout_name || name);
    db.prepare('INSERT OR IGNORE INTO ad_wallets(seller_id,balance) VALUES(?,0)').run(Number(r.lastInsertRowid));
    const admin = db.prepare("SELECT id FROM users WHERE role='admin'").get(); notify(admin && admin.id, 'New seller application', business_name);
    return send(res, 201, { user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)), seller_status: 'pending' }, startSession(res, id));
  }
  if (path_ === '/api/auth/login' && method === 'POST') {
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(esc(body.email).toLowerCase());
    if (!u || hashPw(esc(body.password), u.salt) !== u.password_hash) return send(res, 401, { error: 'Wrong email or password' });
    const sp = u.role === 'seller' ? sellerOf(u.id) : null;
    return send(res, 200, { user: publicUser(u), seller_status: sp ? sp.status : null }, startSession(res, u.id));
  }
  if (path_ === '/api/auth/logout' && method === 'POST') {
    const mm = (req.headers.cookie || '').match(/sid=([a-f0-9]+)/);
    if (mm) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(crypto.createHash('sha256').update(mm[1]).digest('hex'));
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0' });
  }
  if (path_ === '/api/auth/me') {
    const sp = user && user.role === 'seller' ? sellerOf(user.id) : null;
    return send(res, 200, { user: publicUser(user), seller: sp || null, wallet_balance: user ? walletBalance(user.id) : 0 });
  }
  if (path_ === '/api/auth/change-password' && method === 'POST') {
    if (!need()) return;
    if (!body.new_password || body.new_password.length < 6) return send(res, 400, { error: 'Password min 6 chars' });
    if (hashPw(esc(body.current_password), user.salt) !== user.password_hash) return send(res, 401, { error: 'Current password wrong' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE users SET salt=?,password_hash=? WHERE id=?').run(salt, hashPw(body.new_password, salt), user.id);
    return send(res, 200, { ok: true });
  }

  /* ---- public catalog ---- */
  if (path_ === '/api/categories') return send(res, 200, { categories: db.prepare('SELECT * FROM categories ORDER BY sort_order').all().map(c => ({ ...c, subcategories: JSON.parse(c.subcategories || '[]') })) });
  if (path_ === '/api/settings') return send(res, 200, { store_name: setting('store_name', 'Roisen'), theme_primary: setting('theme_primary', '#064e3b'), theme_accent: setting('theme_accent', '#f97316'), commission_percent: Number(setting('commission_percent', '20')) });
  if (path_ === '/api/blog') return send(res, 200, { posts: db.prepare('SELECT * FROM blog_posts ORDER BY id DESC').all() });
  if (path_ === '/api/products' && method === 'GET') {
    let sql = PRODUCT_SELECT + " WHERE p.status='approved' AND s.status='approved' AND p.stock>=0";
    const args = [];
    if (url.searchParams.get('category')) { sql += ' AND c.name=?'; args.push(url.searchParams.get('category')); }
    if (url.searchParams.get('store')) { sql += ' AND s.business_name=?'; args.push(url.searchParams.get('store')); }
    if (url.searchParams.get('q')) { sql += ' AND (p.title LIKE ? OR p.description LIKE ? OR c.name LIKE ?)'; const q = '%' + url.searchParams.get('q') + '%'; args.push(q, q, q); }
    const sort = url.searchParams.get('sort');
    sql += sort === 'price_low' ? ' ORDER BY COALESCE(p.sale_price,p.price) ASC' : sort === 'price_high' ? ' ORDER BY COALESCE(p.sale_price,p.price) DESC'
      : sort === 'rating' ? ' ORDER BY p.rating DESC' : sort === 'bestselling' ? ' ORDER BY p.sold_count DESC'
      : ' ORDER BY (p.rating*20 + p.sold_count/10.0 + p.views/100.0) DESC'; // smart ranking
    return send(res, 200, { products: db.prepare(sql + ' LIMIT 200').all(...args).map(productRow) });
  }
  if ((m = path_.match(/^\/api\/products\/(\d+)$/)) && method === 'GET') {
    const p = db.prepare(PRODUCT_SELECT + ' WHERE p.id=?').get(m[1]);
    if (!p || (p.status !== 'approved' && (!user || (user.role !== 'admin' && sellerOf(user.id)?.id !== p.seller_id)))) return send(res, 404, { error: 'Product not found' });
    db.prepare('UPDATE products SET views=views+1 WHERE id=?').run(m[1]);
    const reviews = db.prepare('SELECT * FROM reviews WHERE product_id=? ORDER BY id DESC').all(m[1]);
    const related = db.prepare(PRODUCT_SELECT + " WHERE p.category_id=? AND p.id<>? AND p.status='approved' LIMIT 6").all(p.category_id, m[1]).map(productRow);
    return send(res, 200, { product: productRow(p), reviews, related });
  }
  if (path_ === '/api/sponsored') {
    const ads = db.prepare(`SELECT a.*,p.title,p.price,p.sale_price,p.image_url,p.rating,s.business_name store_name FROM ad_campaigns a JOIN products p ON p.id=a.product_id JOIN seller_profiles s ON s.id=a.seller_id WHERE a.status='active' AND p.status='approved' AND s.status='approved' ORDER BY a.bid DESC LIMIT 8`).all();
    for (const a of ads) { // server-counted impression; CPM charged per 1000
      db.prepare('UPDATE ad_campaigns SET impressions=impressions+1 WHERE id=?').run(a.id);
      if (a.bid_type === 'CPM' && (a.impressions + 1) % 1000 === 0) chargeAd(a, a.bid, 'cpm');
    }
    return send(res, 200, { sponsored: ads.map(a => ({ ad_id: a.id, product_id: a.product_id, title: a.title, price: a.price, sale_price: a.sale_price, image_url: a.image_url, rating: a.rating, store_name: a.store_name, sponsored: true })) });
  }
  if ((m = path_.match(/^\/api\/ads\/(\d+)\/click$/)) && method === 'POST') {
    const a = db.prepare('SELECT * FROM ad_campaigns WHERE id=?').get(m[1]);
    if (!a || a.status !== 'active') return send(res, 404, { error: 'Ad not active' });
    db.prepare('UPDATE ad_campaigns SET clicks=clicks+1 WHERE id=?').run(a.id);
    let charged = 0;
    if (a.bid_type === 'CPC') charged = chargeAd(a, a.bid, 'cpc');
    return send(res, 200, { ok: true, product_id: a.product_id, charged });
  }

  /* ---- upload ---- */
  if (path_ === '/api/upload' && method === 'POST') {
    if (!user || (user.role !== 'seller' && user.role !== 'admin')) return send(res, 403, { error: 'Seller/admin login required for upload' });
    const mimeExt = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
    if (!mimeExt[body.mime]) return send(res, 400, { error: 'Only jpg/png/webp/gif images allowed' });
    const buf = Buffer.from(esc(body.data_base64).replace(/^data:[^,]+,/, ''), 'base64');
    if (!buf.length || buf.length > 3 * 1024 * 1024) return send(res, 400, { error: 'Image must be under 3MB' });
    const fname = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + mimeExt[body.mime];
    fs.writeFileSync(path.join(UPLOAD_DIR, fname), buf);
    return send(res, 201, { url: '/uploads/' + fname });
  }

  /* ---- orders / checkout (guest or logged in) ---- */
  if (path_ === '/api/orders' && method === 'POST') {
    const { items, customer_name, phone, address, area, payment_method, txn_id, coupon_code, referral_code } = body;
    if (!Array.isArray(items) || !items.length || !customer_name || !phone || !address || !area || !payment_method)
      return send(res, 400, { error: 'Items, name, phone, address, area and payment method required' });
    if (!['COD', 'bKash', 'Nagad', 'Rocket'].includes(payment_method)) return send(res, 400, { error: 'Invalid payment method' });
    if (payment_method !== 'COD' && !txn_id) return send(res, 400, { error: 'Transaction ID required for ' + payment_method });
    const commissionPct = Number(setting('commission_percent', '20'));
    let subtotal = 0; const lines = [];
    for (const it of items) {
      const p = db.prepare(PRODUCT_SELECT + " WHERE p.id=? AND p.status='approved' AND s.status='approved'").get(it.product_id);
      if (!p) return send(res, 400, { error: 'A product is unavailable' });
      const qty = Math.max(1, parseInt(it.qty, 10) || 1);
      if (p.stock < qty) return send(res, 400, { error: `Not enough stock: ${p.title}` });
      const price = p.sale_price || p.price;
      subtotal += price * qty;
      lines.push({ p, qty, price });
    }
    let discount = 0;
    if (coupon_code) {
      const c = db.prepare('SELECT * FROM coupons WHERE code=? AND active=1').get(coupon_code.toUpperCase());
      if (!c) return send(res, 400, { error: 'Invalid coupon' });
      if (subtotal < c.min_order) return send(res, 400, { error: `Coupon needs minimum order ৳${c.min_order}` });
      discount = c.percent ? Math.round(subtotal * c.percent / 100) : Math.min(c.amount, subtotal);
    }
    const delivery = area === 'inside_dhaka' ? 90 : 130;
    const total = subtotal - discount + delivery;
    let referrer = null;
    if (referral_code) {
      referrer = db.prepare('SELECT * FROM users WHERE referral_code=?').get(referral_code.toUpperCase());
      if (referrer && user && referrer.id === user.id) referrer = null; // no self-referral
    }
    db.exec('BEGIN');
    try {
      const oid = Number(db.prepare('INSERT INTO orders(user_id,customer_name,phone,address,area,payment_method,txn_id,coupon_code,referral_code,subtotal,discount,delivery_charge,total) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(user ? user.id : null, customer_name, phone, address, area, payment_method, txn_id || '', coupon_code || '', referral_code || '', subtotal, discount, delivery, total).lastInsertRowid);
      const bySeller = {};
      for (const l of lines) (bySeller[l.p.seller_id] = bySeller[l.p.seller_id] || []).push(l);
      const suborders = [];
      for (const [sellerId, ls] of Object.entries(bySeller)) {
        const sSub = ls.reduce((a, l) => a + l.price * l.qty, 0);
        const shareDiscount = subtotal ? Math.round(discount * sSub / subtotal) : 0;
        const eligible = sSub - shareDiscount;
        const commission = Math.round(eligible * commissionPct / 100);
        const sid = Number(db.prepare('INSERT INTO suborders(order_id,seller_id,subtotal,commission,seller_net) VALUES(?,?,?,?,?)')
          .run(oid, sellerId, eligible, commission, eligible - commission).lastInsertRowid);
        for (const l of ls) {
          db.prepare('INSERT INTO order_items(order_id,suborder_id,product_id,title,price,qty) VALUES(?,?,?,?,?,?)').run(oid, sid, l.p.id, l.p.title, l.price, l.qty);
          db.prepare('UPDATE products SET stock=stock-?,sold_count=sold_count+? WHERE id=?').run(l.qty, l.qty, l.p.id);
        }
        const sp = db.prepare('SELECT * FROM seller_profiles WHERE id=?').get(sellerId);
        notify(sp.user_id, 'New order', `Order #${oid} — ৳${eligible}`);
        suborders.push({ id: sid, seller_id: Number(sellerId), store_name: sp.business_name, subtotal: eligible, commission, seller_net: eligible - commission, status: 'new' });
      }
      let referralReward = 0;
      if (referrer) {
        referralReward = referralTier(total - delivery);
        if (referralReward > 0) db.prepare("INSERT OR IGNORE INTO referral_rewards(referrer_id,order_id,amount,status) VALUES(?,?,?,'pending')").run(referrer.id, oid, referralReward);
      }
      db.exec('COMMIT');
      return send(res, 201, { order: { id: oid, subtotal, discount, delivery_charge: delivery, total, payment_method, status: 'pending' }, suborders, referral_reward_pending: referralReward });
    } catch (e) { db.exec('ROLLBACK'); return send(res, 500, { error: e.message }); }
  }

  /* ---- customer ---- */
  if (path_ === '/api/my/orders') {
    if (!need('customer')) return;
    const orders = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(user.id);
    for (const o of orders) {
      o.items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id);
      o.suborders = db.prepare('SELECT so.*,s.business_name store_name FROM suborders so JOIN seller_profiles s ON s.id=so.seller_id WHERE so.order_id=?').all(o.id);
    }
    return send(res, 200, { orders });
  }
  if ((m = path_.match(/^\/api\/my\/orders\/(\d+)\/cancel$/)) && method === 'POST') {
    if (!need('customer')) return;
    const o = db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(m[1], user.id);
    if (!o) return send(res, 404, { error: 'Order not found' });
    if (!['pending'].includes(o.status)) return send(res, 400, { error: 'Only pending orders can be cancelled' });
    db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(o.id);
    db.prepare("UPDATE suborders SET status='cancelled' WHERE order_id=?").run(o.id);
    db.prepare("UPDATE referral_rewards SET status='cancelled' WHERE order_id=? AND status='pending'").run(o.id);
    for (const it of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id))
      db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(it.qty, it.product_id);
    return send(res, 200, { ok: true });
  }
  if (path_ === '/api/my/wishlist' && method === 'GET') { if (!need('customer')) return; return send(res, 200, { products: db.prepare(PRODUCT_SELECT + ' JOIN wishlist w ON w.product_id=p.id WHERE w.user_id=?').all(user.id).map(productRow) }); }
  if (path_ === '/api/my/wishlist' && method === 'POST') { if (!need('customer')) return; db.prepare('INSERT OR IGNORE INTO wishlist(user_id,product_id) VALUES(?,?)').run(user.id, body.product_id); return send(res, 200, { ok: true }); }
  if ((m = path_.match(/^\/api\/my\/wishlist\/(\d+)$/)) && method === 'DELETE') { if (!need('customer')) return; db.prepare('DELETE FROM wishlist WHERE user_id=? AND product_id=?').run(user.id, m[1]); return send(res, 200, { ok: true }); }
  if (path_ === '/api/my/wallet') {
    if (!need('customer')) return;
    return send(res, 200, {
      balance: walletBalance(user.id),
      transactions: db.prepare('SELECT * FROM wallet_transactions WHERE user_id=? ORDER BY id DESC').all(user.id),
      referral_code: user.referral_code,
      referral_rewards: db.prepare('SELECT * FROM referral_rewards WHERE referrer_id=? ORDER BY id DESC').all(user.id),
      notifications: db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30').all(user.id)
    });
  }
  if (path_ === '/api/my/addresses' && method === 'GET') { if (!need('customer')) return; return send(res, 200, { addresses: db.prepare('SELECT * FROM addresses WHERE user_id=?').all(user.id) }); }
  if (path_ === '/api/my/addresses' && method === 'POST') { if (!need('customer')) return; db.prepare('INSERT INTO addresses(user_id,label,address,area,phone) VALUES(?,?,?,?,?)').run(user.id, body.label || 'Home', body.address, body.area || '', body.phone || ''); return send(res, 201, { ok: true }); }
  if (path_ === '/api/my/profile' && method === 'PATCH') { if (!need()) return; db.prepare('UPDATE users SET name=?,phone=? WHERE id=?').run(body.name || user.name, body.phone || user.phone, user.id); return send(res, 200, { ok: true }); }
  if (path_ === '/api/reviews' && method === 'POST') {
    if (!need('customer')) return;
    const rating = Math.min(5, Math.max(1, parseInt(body.rating, 10) || 5));
    db.prepare('INSERT INTO reviews(product_id,user_id,name,rating,body) VALUES(?,?,?,?,?)').run(body.product_id, user.id, user.name, rating, body.body || '');
    const agg = db.prepare('SELECT AVG(rating) a,COUNT(*) c FROM reviews WHERE product_id=?').get(body.product_id);
    db.prepare('UPDATE products SET rating=?,review_count=? WHERE id=?').run(Math.round(agg.a * 10) / 10, agg.c, body.product_id);
    return send(res, 201, { ok: true });
  }

  /* ---- support chat (customer/seller <-> admin, shared server state) ---- */
  if (path_ === '/api/support' && method === 'GET') {
    if (!need()) return;
    if (user.role === 'admin') {
      const convs = db.prepare(`SELECT conversation_key, MAX(created_at) last_at, COUNT(*) messages, SUM(CASE WHEN sender_role<>'admin' AND is_read=0 THEN 1 ELSE 0 END) unread FROM support_messages GROUP BY conversation_key ORDER BY last_at DESC`).all();
      for (const c of convs) { const uid = Number(c.conversation_key.split(':')[1]); const u = db.prepare('SELECT name,email,role FROM users WHERE id=?').get(uid); c.user = u; }
      return send(res, 200, { conversations: convs });
    }
    const key = 'user:' + user.id;
    return send(res, 200, { messages: db.prepare('SELECT * FROM support_messages WHERE conversation_key=? ORDER BY id').all(key) });
  }
  if (path_ === '/api/support' && method === 'POST') {
    if (!need()) return;
    if (!body.body) return send(res, 400, { error: 'Message required' });
    let key, notifyUser = null;
    if (user.role === 'admin') { key = body.conversation_key; if (!key) return send(res, 400, { error: 'conversation_key required' }); notifyUser = Number(key.split(':')[1]); }
    else { key = 'user:' + user.id; const a = db.prepare("SELECT id FROM users WHERE role='admin'").get(); notifyUser = a && a.id; }
    db.prepare('INSERT INTO support_messages(conversation_key,sender_id,sender_role,body) VALUES(?,?,?,?)').run(key, user.id, user.role, body.body);
    notify(notifyUser, 'Support message', esc(body.body).slice(0, 80));
    return send(res, 201, { ok: true, conversation_key: key });
  }
  if ((m = path_.match(/^\/api\/support\/thread$/)) && method === 'GET') {
    if (!adminOnly()) return;
    const key = url.searchParams.get('key');
    db.prepare("UPDATE support_messages SET is_read=1 WHERE conversation_key=? AND sender_role<>'admin'").run(key);
    return send(res, 200, { messages: db.prepare('SELECT * FROM support_messages WHERE conversation_key=? ORDER BY id').all(key) });
  }

  /* ---- seller ---- */
  const mySeller = () => { if (!user || user.role !== 'seller') return null; return sellerOf(user.id); };
  if (path_.startsWith('/api/seller/')) {
    const sp = mySeller();
    if (!sp) return send(res, 403, { error: 'Seller login required' });
    if (path_ === '/api/seller/dashboard') {
      const subs = db.prepare('SELECT * FROM suborders WHERE seller_id=?').all(sp.id);
      const delivered = subs.filter(s => s.status === 'delivered');
      return send(res, 200, {
        seller: sp,
        stats: {
          total_sales: delivered.reduce((a, s) => a + s.subtotal, 0),
          total_orders: subs.length, pending_orders: subs.filter(s => ['new', 'accepted', 'processing'].includes(s.status)).length,
          delivered_orders: delivered.length, cancelled_orders: subs.filter(s => s.status === 'cancelled').length,
          total_products: db.prepare('SELECT COUNT(*) c FROM products WHERE seller_id=?').get(sp.id).c,
          active_products: db.prepare("SELECT COUNT(*) c FROM products WHERE seller_id=? AND status='approved'").get(sp.id).c,
          pending_products: db.prepare("SELECT COUNT(*) c FROM products WHERE seller_id=? AND status='pending'").get(sp.id).c,
          commission_total: delivered.reduce((a, s) => a + s.commission, 0),
          net_earnings: delivered.reduce((a, s) => a + s.seller_net, 0),
          wallet_balance: walletBalance(user.id),
          ad_balance: (db.prepare('SELECT balance FROM ad_wallets WHERE seller_id=?').get(sp.id) || { balance: 0 }).balance
        }
      });
    }
    if (path_ === '/api/seller/products' && method === 'GET')
      return send(res, 200, { products: db.prepare(PRODUCT_SELECT + ' WHERE p.seller_id=? ORDER BY p.id DESC').all(sp.id).map(productRow) });
    if (path_ === '/api/seller/products' && method === 'POST') {
      if (sp.status !== 'approved') return send(res, 403, { error: 'Seller account not approved yet (status: ' + sp.status + ')' });
      const { title, category_id, description, brand, price, sale_price, stock, image_url } = body;
      if (!title || !category_id || !price) return send(res, 400, { error: 'Title, category and price required' });
      const r = db.prepare("INSERT INTO products(seller_id,category_id,title,description,brand,price,sale_price,stock,status,image_url) VALUES(?,?,?,?,?,?,?,?, 'pending',?)")
        .run(sp.id, category_id, title, description || '', brand || sp.business_name, parseInt(price, 10), sale_price ? parseInt(sale_price, 10) : null, parseInt(stock, 10) || 0, image_url || '/images/product-1.svg');
      const a = db.prepare("SELECT id FROM users WHERE role='admin'").get(); notify(a && a.id, 'Product pending approval', title);
      return send(res, 201, { id: Number(r.lastInsertRowid), status: 'pending' });
    }
    if ((m = path_.match(/^\/api\/seller\/products\/(\d+)$/)) && method === 'PATCH') {
      const p = db.prepare('SELECT * FROM products WHERE id=? AND seller_id=?').get(m[1], sp.id);
      if (!p) return send(res, 404, { error: 'Product not found' });
      if (body.status && ['paused', 'approved', 'draft'].includes(body.status))
        db.prepare('UPDATE products SET status=? WHERE id=?').run(body.status === 'approved' && p.status === 'paused' ? 'approved' : body.status, p.id);
      if (body.price) db.prepare('UPDATE products SET price=? WHERE id=?').run(parseInt(body.price, 10), p.id);
      if (body.sale_price !== undefined) db.prepare('UPDATE products SET sale_price=? WHERE id=?').run(body.sale_price ? parseInt(body.sale_price, 10) : null, p.id);
      if (body.stock !== undefined) db.prepare('UPDATE products SET stock=? WHERE id=?').run(parseInt(body.stock, 10), p.id);
      if (body.title) db.prepare('UPDATE products SET title=? WHERE id=?').run(body.title, p.id);
      return send(res, 200, { ok: true });
    }
    if (path_ === '/api/seller/suborders') {
      const subs = db.prepare(`SELECT so.*,o.customer_name,o.phone,o.address,o.area,o.payment_method,o.txn_id,o.created_at order_date FROM suborders so JOIN orders o ON o.id=so.order_id WHERE so.seller_id=? ORDER BY so.id DESC`).all(sp.id);
      for (const s of subs) s.items = db.prepare('SELECT * FROM order_items WHERE suborder_id=?').all(s.id);
      return send(res, 200, { suborders: subs });
    }
    if ((m = path_.match(/^\/api\/seller\/suborders\/(\d+)\/status$/)) && method === 'POST') {
      const s = db.prepare('SELECT * FROM suborders WHERE id=? AND seller_id=?').get(m[1], sp.id);
      if (!s) return send(res, 404, { error: 'Suborder not found (not yours)' });
      const allowed = ['accepted', 'processing', 'ready_to_ship', 'shipped', 'delivered', 'cancelled', 'returned'];
      if (!allowed.includes(body.status)) return send(res, 400, { error: 'Invalid status' });
      settleSuborder(s, body.status);
      return send(res, 200, { ok: true });
    }
    if (path_ === '/api/seller/earnings') {
      return send(res, 200, {
        wallet_balance: walletBalance(user.id),
        transactions: db.prepare('SELECT * FROM wallet_transactions WHERE user_id=? ORDER BY id DESC').all(user.id),
        suborders: db.prepare('SELECT * FROM suborders WHERE seller_id=? ORDER BY id DESC').all(sp.id),
        withdrawals: db.prepare('SELECT * FROM withdrawals WHERE seller_id=? ORDER BY id DESC').all(sp.id),
        commission_percent: Number(setting('commission_percent', '20'))
      });
    }
    if (path_ === '/api/seller/withdrawals' && method === 'POST') {
      const amount = parseInt(body.amount, 10);
      if (!amount || amount <= 0) return send(res, 400, { error: 'Valid amount required' });
      const pending = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM withdrawals WHERE seller_id=? AND status IN ('pending','processing')").get(sp.id).s;
      if (amount > walletBalance(user.id) - pending) return send(res, 400, { error: 'Amount exceeds available balance' });
      const r = db.prepare('INSERT INTO withdrawals(seller_id,amount,method,number) VALUES(?,?,?,?)').run(sp.id, amount, body.method || sp.payout_method, body.number || sp.payout_number);
      const a = db.prepare("SELECT id FROM users WHERE role='admin'").get(); notify(a && a.id, 'Withdrawal request', `৳${amount} from ${sp.business_name}`);
      return send(res, 201, { id: Number(r.lastInsertRowid), status: 'pending' });
    }
    if (path_ === '/api/seller/payout' && method === 'PATCH') {
      db.prepare('UPDATE seller_profiles SET payout_method=?,payout_number=?,payout_name=?,business_name=?,address=? WHERE id=?')
        .run(body.payout_method || sp.payout_method, body.payout_number || sp.payout_number, body.payout_name || sp.payout_name, body.business_name || sp.business_name, body.address || sp.address, sp.id);
      return send(res, 200, { ok: true });
    }
    if (path_ === '/api/seller/ads' && method === 'GET') {
      return send(res, 200, {
        campaigns: db.prepare('SELECT a.*,p.title product_title,p.image_url FROM ad_campaigns a JOIN products p ON p.id=a.product_id WHERE a.seller_id=? ORDER BY a.id DESC').all(sp.id),
        ad_balance: (db.prepare('SELECT balance FROM ad_wallets WHERE seller_id=?').get(sp.id) || { balance: 0 }).balance,
        ad_transactions: db.prepare('SELECT * FROM ad_wallet_transactions WHERE seller_id=? ORDER BY id DESC').all(sp.id)
      });
    }
    if (path_ === '/api/seller/ads' && method === 'POST') {
      const p = db.prepare("SELECT * FROM products WHERE id=? AND seller_id=? AND status='approved'").get(body.product_id, sp.id);
      if (!p) return send(res, 400, { error: 'Choose your own approved product' });
      const r = db.prepare('INSERT INTO ad_campaigns(seller_id,product_id,name,placement,bid_type,bid,daily_budget) VALUES(?,?,?,?,?,?,?)')
        .run(sp.id, p.id, body.name || p.title, body.placement || 'search', body.bid_type === 'CPM' ? 'CPM' : 'CPC', parseInt(body.bid, 10) || 10, parseInt(body.daily_budget, 10) || 100);
      return send(res, 201, { id: Number(r.lastInsertRowid), status: 'pending' });
    }
    if ((m = path_.match(/^\/api\/seller\/ads\/(\d+)\/status$/)) && method === 'POST') {
      const a = db.prepare('SELECT * FROM ad_campaigns WHERE id=? AND seller_id=?').get(m[1], sp.id);
      if (!a) return send(res, 404, { error: 'Campaign not found' });
      if (['paused', 'active'].includes(body.status) && a.status !== 'pending' && a.status !== 'rejected')
        db.prepare('UPDATE ad_campaigns SET status=? WHERE id=?').run(body.status, a.id);
      return send(res, 200, { ok: true });
    }
    if (path_ === '/api/seller/ad-wallet/topup' && method === 'POST') {
      const amount = parseInt(body.amount, 10);
      if (!amount || amount <= 0 || !body.txn_id) return send(res, 400, { error: 'Amount and transaction ID required' });
      const r = db.prepare("INSERT INTO ad_wallet_transactions(seller_id,type,amount,method,txn_id,status) VALUES(?,'topup',?,?,?,'pending')").run(sp.id, amount, body.method || 'bKash', body.txn_id);
      return send(res, 201, { id: Number(r.lastInsertRowid), status: 'pending', note: 'Admin verifies transaction ID, then balance is credited.' });
    }
    return send(res, 404, { error: 'Unknown seller route' });
  }

  /* ---- admin ---- */
  if (path_.startsWith('/api/admin/')) {
    if (!adminOnly()) return;
    if (path_ === '/api/admin/dashboard') {
      const one = sql => db.prepare(sql).get().c;
      return send(res, 200, { stats: {
        customers: one("SELECT COUNT(*) c FROM users WHERE role='customer'"), sellers: one('SELECT COUNT(*) c FROM seller_profiles'),
        pending_sellers: one("SELECT COUNT(*) c FROM seller_profiles WHERE status='pending'"),
        products: one('SELECT COUNT(*) c FROM products'), pending_products: one("SELECT COUNT(*) c FROM products WHERE status='pending'"),
        orders: one('SELECT COUNT(*) c FROM orders'), pending_orders: one("SELECT COUNT(*) c FROM orders WHERE status='pending'"),
        sales: db.prepare("SELECT COALESCE(SUM(total),0) c FROM orders WHERE status<>'cancelled'").get().c,
        commission: db.prepare("SELECT COALESCE(SUM(commission),0) c FROM suborders WHERE status='delivered'").get().c,
        referral_pending: db.prepare("SELECT COALESCE(SUM(amount),0) c FROM referral_rewards WHERE status='pending'").get().c,
        withdrawals_pending: one("SELECT COUNT(*) c FROM withdrawals WHERE status='pending'"),
        ad_revenue: db.prepare('SELECT COALESCE(SUM(spent),0) c FROM ad_campaigns').get().c,
        support_unread: one("SELECT COUNT(*) c FROM support_messages WHERE sender_role<>'admin' AND is_read=0")
      }, latest_orders: db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 10').all() });
    }
    if (path_ === '/api/admin/sellers') return send(res, 200, { sellers: db.prepare('SELECT s.*,u.name,u.email,u.phone FROM seller_profiles s JOIN users u ON u.id=s.user_id ORDER BY s.id DESC').all() });
    if ((m = path_.match(/^\/api\/admin\/sellers\/(\d+)\/status$/)) && method === 'POST') {
      if (!['approved', 'rejected', 'suspended', 'pending'].includes(body.status)) return send(res, 400, { error: 'Invalid status' });
      db.prepare('UPDATE seller_profiles SET status=? WHERE id=?').run(body.status, m[1]);
      const sp = db.prepare('SELECT * FROM seller_profiles WHERE id=?').get(m[1]);
      notify(sp.user_id, 'Seller account ' + body.status, sp.business_name); audit(user.id, 'seller_status', `${m[1]} -> ${body.status}`);
      return send(res, 200, { ok: true });
    }
    if (path_ === '/api/admin/products') return send(res, 200, { products: db.prepare(PRODUCT_SELECT + ' ORDER BY p.id DESC LIMIT 300').all().map(productRow) });
    if ((m = path_.match(/^\/api\/admin\/products\/(\d+)\/status$/)) && method === 'POST') {
      if (!['approved', 'rejected', 'paused', 'pending'].includes(body.status)) return send(res, 400, { error: 'Invalid status' });
      db.prepare('UPDATE products SET status=? WHERE id=?').run(body.status, m[1]);
      const p = db.prepare('SELECT * FROM products WHERE id=?').get(m[1]);
      const sp = db.prepare('SELECT * FROM seller_profiles WHERE id=?').get(p.seller_id);
      notify(sp.user_id, 'Product ' + body.status, p.title); audit(user.id, 'product_status', `${m[1]} -> ${body.status}`);
      return send(res, 200, { ok: true });
    }
    if ((m = path_.match(/^\/api\/admin\/products\/(\d+)$/)) && method === 'PATCH') {
      const p = db.prepare('SELECT * FROM products WHERE id=?').get(m[1]); if (!p) return send(res, 404, { error: 'Not found' });
      db.prepare('UPDATE products SET title=?,price=?,sale_price=?,stock=?,category_id=?,image_url=? WHERE id=?')
        .run(body.title || p.title, body.price ? parseInt(body.price, 10) : p.price, body.sale_price !== undefined ? (body.sale_price ? parseInt(body.sale_price, 10) : null) : p.sale_price,
          body.stock !== undefined ? parseInt(body.stock, 10) : p.stock, body.category_id || p.category_id, body.image_url || p.image_url, p.id);
      audit(user.id, 'product_edit', String(p.id)); return send(res, 200, { ok: true });
    }
    if ((m = path_.match(/^\/api\/admin\/products\/(\d+)$/)) && method === 'DELETE') {
      db.prepare('DELETE FROM products WHERE id=?').run(m[1]); audit(user.id, 'product_delete', m[1]); return send(res, 200, { ok: true });
    }
    if (path_ === '/api/admin/orders') {
      const orders = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').all();
      for (const o of orders) { o.items = db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id); o.suborders = db.prepare('SELECT so.*,s.business_name store_name FROM suborders so JOIN seller_profiles s ON s.id=so.seller_id WHERE so.order_id=?').all(o.id); }
      return send(res, 200, { orders });
    }
    if ((m = path_.match(/^\/api\/admin\/orders\/(\d+)\/status$/)) && method === 'POST') {
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(body.status, m[1]); audit(user.id, 'order_status', `${m[1]} -> ${body.status}`); return send(res, 200, { ok: true });
    }
    if ((m = path_.match(/^\/api\/admin\/suborders\/(\d+)\/status$/)) && method === 'POST') {
      const s = db.prepare('SELECT * FROM suborders WHERE id=?').get(m[1]); if (!s) return send(res, 404, { error: 'Not found' });
      settleSuborder(s, body.status); audit(user.id, 'suborder_status', `${m[1]} -> ${body.status}`); return send(res, 200, { ok: true });
    }
    if (path_ === '/api/admin/commissions') return send(res, 200, { suborders: db.prepare('SELECT so.*,s.business_name store_name FROM suborders so JOIN seller_profiles s ON s.id=so.seller_id ORDER BY so.id DESC').all(), commission_percent: Number(setting('commission_percent', '20')) });
    if (path_ === '/api/admin/referral') return send(res, 200, { rewards: db.prepare('SELECT r.*,u.name,u.email FROM referral_rewards r JOIN users u ON u.id=r.referrer_id ORDER BY r.id DESC').all(), tiers: JSON.parse(setting('referral_tiers', '[[1000,20],[2000,50],[5000,100]]')) });
    if ((m = path_.match(/^\/api\/admin\/referral\/(\d+)\/status$/)) && method === 'POST') {
      const r = db.prepare('SELECT * FROM referral_rewards WHERE id=?').get(m[1]); if (!r) return send(res, 404, { error: 'Not found' });
      if (body.status === 'approved' && r.status === 'pending') { credit(r.referrer_id, 'referral', r.amount, 'order:' + r.order_id, 'Referral reward'); db.prepare("UPDATE referral_rewards SET status='approved' WHERE id=?").run(r.id); }
      else if (body.status === 'rejected') db.prepare("UPDATE referral_rewards SET status='rejected' WHERE id=?").run(r.id);
      audit(user.id, 'referral_status', `${m[1]} -> ${body.status}`); return send(res, 200, { ok: true });
    }
    if (path_ === '/api/admin/withdrawals') return send(res, 200, { withdrawals: db.prepare('SELECT w.*,s.business_name FROM withdrawals w JOIN seller_profiles s ON s.id=w.seller_id ORDER BY w.id DESC').all() });
    if ((m = path_.match(/^\/api\/admin\/withdrawals\/(\d+)\/status$/)) && method === 'POST') {
      const w = db.prepare('SELECT * FROM withdrawals WHERE id=?').get(m[1]); if (!w) return send(res, 404, { error: 'Not found' });
      if (body.status === 'paid' && w.status !== 'paid') {
        const sp = db.prepare('SELECT * FROM seller_profiles WHERE id=?').get(w.seller_id);
        credit(sp.user_id, 'withdrawal', -w.amount, 'withdrawal:' + w.id, `Paid via ${w.method} ${w.number}`);
        notify(sp.user_id, 'Withdrawal paid', `৳${w.amount}`);
      }
      db.prepare('UPDATE withdrawals SET status=? WHERE id=?').run(body.status, w.id);
      audit(user.id, 'withdrawal_status', `${m[1]} -> ${body.status}`); return send(res, 200, { ok: true });
    }
    if (path_ === '/api/admin/ads') return send(res, 200, {
      campaigns: db.prepare('SELECT a.*,p.title product_title,s.business_name FROM ad_campaigns a JOIN products p ON p.id=a.product_id JOIN seller_profiles s ON s.id=a.seller_id ORDER BY a.id DESC').all(),
      topups: db.prepare('SELECT t.*,s.business_name FROM ad_wallet_transactions t JOIN seller_profiles s ON s.id=t.seller_id ORDER BY t.id DESC').all()
    });
    if ((m = path_.match(/^\/api\/admin\/ads\/(\d+)\/status$/)) && method === 'POST') {
      db.prepare('UPDATE ad_campaigns SET status=? WHERE id=?').run(body.status, m[1]); audit(user.id, 'ad_status', `${m[1]} -> ${body.status}`); return send(res, 200, { ok: true });
    }
    if ((m = path_.match(/^\/api\/admin\/ad-topups\/(\d+)\/status$/)) && method === 'POST') {
      const t = db.prepare('SELECT * FROM ad_wallet_transactions WHERE id=?').get(m[1]); if (!t) return send(res, 404, { error: 'Not found' });
      if (body.status === 'approved' && t.status === 'pending') db.prepare('UPDATE ad_wallets SET balance=balance+? WHERE seller_id=?').run(t.amount, t.seller_id);
      db.prepare('UPDATE ad_wallet_transactions SET status=? WHERE id=?').run(body.status, t.id); return send(res, 200, { ok: true });
    }
    if (path_ === '/api/admin/categories' && method === 'POST') {
      if (!body.name) return send(res, 400, { error: 'Name required' });
      const max = db.prepare('SELECT COALESCE(MAX(sort_order),0) m FROM categories').get().m;
      db.prepare('INSERT INTO categories(name,slug,subcategories,image_url,sort_order) VALUES(?,?,?,?,?)')
        .run(body.name, body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), JSON.stringify(body.subcategories || []), body.image_url || '/images/cat-9.svg', max + 1);
      return send(res, 201, { ok: true });
    }
    if (path_ === '/api/admin/coupons' && method === 'GET') return send(res, 200, { coupons: db.prepare('SELECT * FROM coupons ORDER BY id DESC').all() });
    if (path_ === '/api/admin/coupons' && method === 'POST') {
      db.prepare('INSERT INTO coupons(code,percent,amount,min_order) VALUES(?,?,?,?)').run(esc(body.code).toUpperCase(), parseInt(body.percent, 10) || 0, parseInt(body.amount, 10) || 0, parseInt(body.min_order, 10) || 0);
      return send(res, 201, { ok: true });
    }
    if ((m = path_.match(/^\/api\/admin\/coupons\/(\d+)$/)) && method === 'DELETE') { db.prepare('DELETE FROM coupons WHERE id=?').run(m[1]); return send(res, 200, { ok: true }); }
    if (path_ === '/api/admin/reviews') return send(res, 200, { reviews: db.prepare('SELECT r.*,p.title FROM reviews r JOIN products p ON p.id=r.product_id ORDER BY r.id DESC').all() });
    if ((m = path_.match(/^\/api\/admin\/reviews\/(\d+)$/)) && method === 'DELETE') { db.prepare('DELETE FROM reviews WHERE id=?').run(m[1]); return send(res, 200, { ok: true }); }
    if (path_ === '/api/admin/blog' && method === 'POST') { db.prepare('INSERT INTO blog_posts(title,body) VALUES(?,?)').run(body.title, body.body || ''); return send(res, 201, { ok: true }); }
    if (path_ === '/api/admin/users') return send(res, 200, { users: db.prepare('SELECT id,name,email,phone,role,referral_code,created_at FROM users ORDER BY id DESC').all() });
    if (path_ === '/api/admin/reports') return send(res, 200, {
      by_category: db.prepare(`SELECT c.name,COALESCE(SUM(oi.price*oi.qty),0) sales,COUNT(DISTINCT oi.order_id) orders FROM categories c LEFT JOIN products p ON p.category_id=c.id LEFT JOIN order_items oi ON oi.product_id=p.id GROUP BY c.id ORDER BY sales DESC`).all(),
      by_seller: db.prepare(`SELECT s.business_name,COALESCE(SUM(so.subtotal),0) sales,COALESCE(SUM(so.commission),0) commission,COALESCE(SUM(so.seller_net),0) seller_net FROM seller_profiles s LEFT JOIN suborders so ON so.seller_id=s.id AND so.status='delivered' GROUP BY s.id ORDER BY sales DESC`).all(),
      audit: db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 50').all()
    });
    if (path_ === '/api/admin/settings' && method === 'GET') return send(res, 200, { settings: Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value])) });
    if (path_ === '/api/admin/settings' && method === 'PATCH') {
      for (const [k, v] of Object.entries(body)) setSetting(k, typeof v === 'object' ? JSON.stringify(v) : v);
      audit(user.id, 'settings', Object.keys(body).join(',')); return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Unknown admin route' });
  }
  return send(res, 404, { error: 'Not found' });
}

function chargeAd(campaign, amount, kind) {
  const w = db.prepare('SELECT balance FROM ad_wallets WHERE seller_id=?').get(campaign.seller_id);
  if (!w || w.balance < amount || campaign.spent + amount > campaign.daily_budget * 30) {
    db.prepare("UPDATE ad_campaigns SET status='paused' WHERE id=?").run(campaign.id);
    return 0;
  }
  db.prepare('UPDATE ad_wallets SET balance=balance-? WHERE seller_id=?').run(amount, campaign.seller_id);
  db.prepare('UPDATE ad_campaigns SET spent=spent+? WHERE id=?').run(amount, campaign.id);
  db.prepare("INSERT INTO ad_wallet_transactions(seller_id,type,amount,status,reference) VALUES(?,?,?,'approved',?)").run(campaign.seller_id, kind, -amount, 'campaign:' + campaign.id);
  return amount;
}
function settleSuborder(sub, status) {
  db.prepare('UPDATE suborders SET status=? WHERE id=?').run(status, sub.id);
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(sub.order_id);
  if (status === 'delivered' && !sub.settled) {
    const sp = db.prepare('SELECT * FROM seller_profiles WHERE id=?').get(sub.seller_id);
    credit(sp.user_id, 'sale', sub.seller_net, 'suborder:' + sub.id, `Sale ৳${sub.subtotal} − Roisen commission ৳${sub.commission}`);
    db.prepare('UPDATE suborders SET settled=1 WHERE id=?').run(sub.id);
    notify(sp.user_id, 'Payment credited', `৳${sub.seller_net} for suborder #${sub.id}`);
    // approve referral when all suborders delivered
    const remaining = db.prepare("SELECT COUNT(*) c FROM suborders WHERE order_id=? AND status<>'delivered' AND status<>'cancelled'").get(sub.order_id).c;
    if (!remaining) {
      const r = db.prepare("SELECT * FROM referral_rewards WHERE order_id=? AND status='pending'").get(sub.order_id);
      if (r) { credit(r.referrer_id, 'referral', r.amount, 'order:' + r.order_id, 'Referral reward approved'); db.prepare("UPDATE referral_rewards SET status='approved' WHERE id=?").run(r.id); notify(r.referrer_id, 'Referral reward approved', `৳${r.amount}`); }
      db.prepare("UPDATE orders SET status='delivered' WHERE id=?").run(sub.order_id);
    }
  }
  if (order && order.user_id) notify(order.user_id, 'Order update', `Order #${order.id}: ${status}`);
}

/* ---------- static + server ---------- */
function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' });
    res.end(data);
  });
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/uploads/')) {
      const f = path.join(UPLOAD_DIR, path.basename(url.pathname));
      return serveFile(res, f);
    }
    if (url.pathname.startsWith('/images/')) {
      const rel = path.normalize(decodeURIComponent(url.pathname.slice('/images/'.length)));
      if (rel.startsWith('..')) { res.writeHead(403); return res.end('Forbidden'); }
      return serveFile(res, path.join(ROOT, 'public', 'images', rel));
    }
    if (url.pathname === '/health') return send(res, 200, { ok: true, service: 'roisen-marketplace' });
    return serveFile(res, path.join(ROOT, 'public', 'index.html')); // SPA fallback: /, /sellercentral, /admin, /account
  } catch (e) { return send(res, 500, { error: e.message }); }
});
if (require.main === module) server.listen(PORT, () => console.log(`Roisen Marketplace running on http://localhost:${PORT}`));
module.exports = { server, db };
