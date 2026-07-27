/**
 * DELIVERY BACKEND — YAGONA FAYL VERSIYASI
 * ==========================================
 * Bu fayl butun backend'ni (server, autentifikatsiya, buyurtmalar, kuryer
 * taqsimlash, real-time) BITTA faylga birlashtirgan holati — chunki GitHub'ga
 * mobil brauzerdan papka tuzilishini saqlab yuklash qiyin bo'lgani uchun,
 * shu fayl + package.json'ni alohida-alohida "Add file" orqali yuklash kifoya.
 *
 * O'rnatish: README.md'dagi ko'rsatmalarga qarang.
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');

const googleClient = process.env.GOOGLE_CLIENT_ID ? new OAuth2Client(process.env.GOOGLE_CLIENT_ID) : null;

// ================================================================
// 1. MA'LUMOTLAR BAZASI ULANISHI
// ================================================================
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', (err) => console.error('Kutilmagan xato PostgreSQL pool ichida:', err));

// ================================================================
// 2. RASM YUKLASH (multer)
// ================================================================
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
  },
});
const fileFilter = (req, file, cb) => {
  const allowed = ['image/jpeg', 'image/png', 'image/webp'];
  if (!allowed.includes(file.mimetype)) {
    return cb(new Error('Faqat JPEG, PNG yoki WEBP formatdagi rasm qabul qilinadi'), false);
  }
  cb(null, true);
};
const upload = multer({ storage, fileFilter, limits: { fileSize: 5 * 1024 * 1024 } });

// ================================================================
// 3. MIDDLEWARE (autentifikatsiya, xatolik)
// ================================================================
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token topilmadi' });
  }
  const token = authHeader.split(' ')[1];
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token yaroqsiz yoki muddati tugagan' });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Ruxsat yo\'q' });
    }
    next();
  };
}

function errorHandler(err, req, res, next) {
  console.error(err.stack);
  res.status(err.status || 500).json({ error: err.message || 'Server xatosi yuz berdi' });
}

// ================================================================
// 4. AUTENTIFIKATSIYA (telefon + parol — SMS/Telegram shart emas)
// ================================================================
function signToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '30d' });
}

async function getSettings() {
  const { rows } = await pool.query(`SELECT * FROM platform_settings WHERE id = 1`);
  return rows[0] || { auto_approve_couriers: false, auto_approve_partners: false };
}

// ---- Mijoz: ro'yxatdan o'tish ----
async function registerClient(req, res, next) {
  try {
    const { phone_number, password, full_name } = req.body;
    if (!phone_number || !password) return res.status(400).json({ error: 'phone_number va password majburiy' });
    if (password.length < 6) return res.status(400).json({ error: 'Parol kamida 6 belgidan iborat bo\'lishi kerak' });

    const password_hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (phone_number, password_hash, full_name) VALUES ($1, $2, $3) RETURNING id`,
      [phone_number, password_hash, full_name || null]
    );
    const token = signToken({ id: rows[0].id, role: 'user', phone: phone_number });
    res.status(201).json({ success: true, token });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Bu raqam allaqachon ro\'yxatdan o\'tgan' });
    next(err);
  }
}

// ---- Kuryer: to'liq ro'yxatdan o'tish (parol + profil + hujjatlar bir vaqtda) ----
async function registerCourier(req, res, next) {
  try {
    const {
      phone_number, password, full_name, birth_date, vehicle_type, region, district,
      id_document_number, driver_license_number, vehicle_plate_number,
    } = req.body;

    if (!phone_number || !password || !full_name || !vehicle_type || !id_document_number) {
      return res.status(400).json({ error: 'phone_number, password, full_name, vehicle_type va id_document_number majburiy' });
    }
    if (password.length < 6) return res.status(400).json({ error: 'Parol kamida 6 belgidan iborat bo\'lishi kerak' });
    if (['moto', 'car'].includes(vehicle_type) && !driver_license_number) {
      return res.status(400).json({ error: 'Moto/avto kuryer uchun haydovchilik guvohnomasi raqami majburiy' });
    }

    const settings = await getSettings();
    const autoApprove = settings.auto_approve_couriers;
    const password_hash = await bcrypt.hash(password, 10);
    const fileUrl = (field) => req.files?.[field]?.[0] ? `/uploads/${req.files[field][0].filename}` : null;

    const { rows } = await pool.query(
      `INSERT INTO couriers (
         phone_number, password_hash, full_name, birth_date, vehicle_type, region, district,
         id_document_number, id_document_photo_url, selfie_photo_url,
         driver_license_number, driver_license_photo_url, vehicle_plate_number, vehicle_photo_url,
         verification_status, is_verified
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [phone_number, password_hash, full_name, birth_date || null, vehicle_type, region || null, district || null,
       id_document_number, fileUrl('id_document_photo'), fileUrl('selfie_photo'),
       driver_license_number || null, fileUrl('driver_license_photo'), vehicle_plate_number || null, fileUrl('vehicle_photo'),
       autoApprove ? 'approved' : 'pending', autoApprove]
    );

    const token = signToken({ id: rows[0].id, role: 'courier', phone: phone_number });
    res.status(201).json({ success: true, token, auto_approved: autoApprove });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Bu raqam allaqachon ro\'yxatdan o\'tgan' });
    next(err);
  }
}

// ---- Hamkor: to'liq ro'yxatdan o'tish ----
async function registerPartner(req, res, next) {
  try {
    const {
      phone_number, password, business_name, business_type, region, district, address_text,
      owner_full_name, owner_passport_number, business_license_number,
    } = req.body;

    if (!phone_number || !password || !business_name || !business_type ||
        !owner_full_name || !owner_passport_number || !business_license_number) {
      return res.status(400).json({
        error: 'phone_number, password, business_name, business_type, owner_full_name, owner_passport_number, business_license_number majburiy',
      });
    }
    if (password.length < 6) return res.status(400).json({ error: 'Parol kamida 6 belgidan iborat bo\'lishi kerak' });

    const settings = await getSettings();
    const autoApprove = settings.auto_approve_partners;
    const password_hash = await bcrypt.hash(password, 10);
    const fileUrl = (field) => req.files?.[field]?.[0] ? `/uploads/${req.files[field][0].filename}` : null;

    const { rows } = await pool.query(
      `INSERT INTO partners (
         owner_phone, password_hash, business_name, business_type, region, district, address_text,
         owner_full_name, owner_passport_number, owner_passport_photo_url,
         business_license_number, business_license_photo_url, storefront_photo_url,
         verification_status, is_active
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [phone_number, password_hash, business_name, business_type, region || null, district || null, address_text || null,
       owner_full_name, owner_passport_number, fileUrl('owner_passport_photo'),
       business_license_number, fileUrl('business_license_photo'), fileUrl('storefront_photo'),
       autoApprove ? 'approved' : 'pending', autoApprove]
    );

    const token = signToken({ id: rows[0].id, role: 'partner', phone: phone_number });
    res.status(201).json({ success: true, token, auto_approved: autoApprove });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Bu raqam allaqachon ro\'yxatdan o\'tgan' });
    next(err);
  }
}

// ---- Kirish (barcha rollar uchun) ----
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const GENERIC_LOGIN_ERROR = 'Telefon raqam yoki parol noto\'g\'ri';

async function login(req, res, next) {
  try {
    const { phone_number, password, role } = req.body;
    if (!phone_number || !password || !role) {
      return res.status(400).json({ error: 'phone_number, password va role majburiy' });
    }

    const validRoles = ['user', 'courier', 'partner', 'admin'];
    if (!validRoles.includes(role)) return res.status(400).json({ error: 'role noto\'g\'ri' });

    const table = role === 'courier' ? 'couriers' : role === 'partner' ? 'partners' : role === 'admin' ? 'admins' : 'users';
    const phoneCol = role === 'partner' ? 'owner_phone' : 'phone_number';

    const { rows } = await pool.query(`SELECT * FROM ${table} WHERE ${phoneCol} = $1`, [phone_number]);
    if (rows.length === 0) return res.status(401).json({ error: GENERIC_LOGIN_ERROR });

    const account = rows[0];

    if (account.locked_until && new Date(account.locked_until) > new Date()) {
      const minutesLeft = Math.ceil((new Date(account.locked_until) - new Date()) / 60000);
      return res.status(429).json({
        error: `Ko'p noto'g'ri urinish sabab hisob vaqtincha bloklandi. ${minutesLeft} daqiqadan so'ng qayta urining.`,
      });
    }

    const passwordMatches = account.password_hash && await bcrypt.compare(password, account.password_hash);
    if (!passwordMatches) {
      const attempts = (account.failed_login_attempts || 0) + 1;
      const shouldLock = attempts >= MAX_FAILED_ATTEMPTS;
      await pool.query(
        `UPDATE ${table} SET failed_login_attempts = $1,
           locked_until = ${shouldLock ? `NOW() + INTERVAL '${LOCKOUT_MINUTES} minutes'` : 'locked_until'}
         WHERE id = $2`,
        [shouldLock ? 0 : attempts, account.id]
      );
      return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
    }

    await pool.query(`UPDATE ${table} SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1`, [account.id]);
    const token = signToken({ id: account.id, role, phone: phone_number });
    res.json({ success: true, token });
  } catch (err) {
    next(err);
  }
}

// ================================================================
// 4.1 GOOGLE / TELEGRAM ORQALI KIRISH
// ================================================================
// Rol -> jadval, telefon ustuni nomi va "ro'yxatdan o'tganda kerakli"
// bo'lgan ustunlarni bitta joyda saqlaymiz (user/courier/partner uchun).
const ROLE_TABLE = {
  user: { table: 'users', phoneCol: 'phone_number' },
  courier: { table: 'couriers', phoneCol: 'phone_number' },
  partner: { table: 'partners', phoneCol: 'owner_phone' },
};

function assertOauthRole(role) {
  if (!ROLE_TABLE[role]) {
    const err = new Error('role faqat user, courier yoki partner bo\'lishi mumkin (admin OAuth orqali kirmaydi)');
    err.status = 400;
    throw err;
  }
  return ROLE_TABLE[role];
}

// Google Identity Services frontendda foydalanuvchiga ID token beradi,
// biz shu tokenni backendda tekshiramiz (Google serverlariga so'rov orqali).
async function verifyGoogleIdToken(idToken) {
  if (!googleClient) {
    const err = new Error('Serverda GOOGLE_CLIENT_ID sozlanmagan');
    err.status = 500;
    throw err;
  }
  const ticket = await googleClient.verifyIdToken({
    idToken,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  return {
    google_id: payload.sub,
    email: payload.email || null,
    full_name: payload.name || null,
    avatar_url: payload.picture || null,
  };
}

// Telegram Login Widget foydalanuvchi ma'lumotlarini + hash imzosini yuboradi.
// Hash'ni bot tokenimiz bilan qayta hisoblab, Telegramdan kelganini tasdiqlaymiz.
// Hujjat: https://core.telegram.org/widgets/login#checking-authorization
function verifyTelegramPayload(data) {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    const err = new Error('Serverda TELEGRAM_BOT_TOKEN sozlanmagan');
    err.status = 500;
    throw err;
  }
  const { hash, ...rest } = data;
  if (!hash) {
    const err = new Error('Telegram ma\'lumotlarida hash topilmadi');
    err.status = 400;
    throw err;
  }

  const checkString = Object.keys(rest)
    .filter((key) => rest[key] !== undefined && rest[key] !== null)
    .sort()
    .map((key) => `${key}=${rest[key]}`)
    .join('\n');

  const secretKey = crypto.createHash('sha256').update(process.env.TELEGRAM_BOT_TOKEN).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  if (computedHash !== hash) {
    const err = new Error('Telegram autentifikatsiyasi yaroqsiz (hash mos kelmadi)');
    err.status = 401;
    throw err;
  }
  // Ma'lumot 24 soatdan eski bo'lsa rad etamiz (takroriy hujum ehtimolini kamaytirish uchun)
  const authAge = Date.now() / 1000 - Number(data.auth_date || 0);
  if (authAge > 86400) {
    const err = new Error('Telegram autentifikatsiyasi muddati o\'tgan, qaytadan urining');
    err.status = 401;
    throw err;
  }

  return {
    telegram_id: Number(data.id),
    full_name: [data.first_name, data.last_name].filter(Boolean).join(' ') || null,
    avatar_url: data.photo_url || null,
  };
}

// Google/Telegram orqali kelgan foydalanuvchini topadi, topilmasa yangi
// hisob yaratadi (parol/telefonsiz — keyinroq profilidan to'ldirishi mumkin).
async function findOrCreateOauthAccount(role, provider, profile) {
  const { table, phoneCol } = assertOauthRole(role);
  const idCol = provider === 'google' ? 'google_id' : 'telegram_id';
  const idVal = provider === 'google' ? profile.google_id : profile.telegram_id;

  const existing = await pool.query(`SELECT * FROM ${table} WHERE ${idCol} = $1`, [idVal]);
  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  // Hamkor (partner) uchun majburiy maydonlar (business_name va h.k.) OAuth orqali
  // to'liq to'ldirilmaydi — shuning uchun hamkor OAuth bilan faqat KIRISH uchun
  // ishlatiladi, agar hisobi oldin yaratilgan bo'lsa. Yangi hamkor hisobi
  // OAuth orqali avtomatik OCHILMAYDI, chunki hujjatlar/biznes ma'lumotlari kerak.
  if (role === 'partner') {
    const err = new Error('Hamkor hisobi topilmadi. Avval "Ro\'yxatdan o\'tish" orqali biznes ma\'lumotlaringizni to\'ldiring, keyin Google/Telegramni profilga ulang.');
    err.status = 404;
    throw err;
  }

  const insertCols = [phoneCol, 'full_name', 'email', 'avatar_url', idCol];
  const values = [null, profile.full_name, profile.email || null, profile.avatar_url, idVal];
  const placeholders = insertCols.map((_, i) => `$${i + 1}`).join(',');

  const { rows } = await pool.query(
    `INSERT INTO ${table} (${insertCols.join(',')}) VALUES (${placeholders}) RETURNING *`,
    values
  );
  return rows[0];
}

function oauthLoginHandler(provider) {
  return async (req, res, next) => {
    try {
      const { role } = req.body;
      assertOauthRole(role);

      const profile = provider === 'google'
        ? await verifyGoogleIdToken(req.body.id_token)
        : verifyTelegramPayload(req.body);

      const account = await findOrCreateOauthAccount(role, provider, profile);

      // Kuryer/hamkor uchun tasdiqlash holatini javobga qo'shamiz (frontend shu bo'yicha ekran ko'rsatadi)
      const extra = {};
      if (role === 'courier') extra.verification_status = account.verification_status;
      if (role === 'partner') extra.verification_status = account.verification_status;

      const token = signToken({ id: account.id, role, phone: account[ROLE_TABLE[role].phoneCol] || null });
      res.json({ success: true, token, is_new_profile: !account.full_name, ...extra });
    } catch (err) {
      next(err);
    }
  };
}

// ================================================================
// 5. KURYER AVTOMATIK TAQSIMLASH
// ================================================================
const OFFER_TIMEOUT_MS = 20 * 1000;
const activeOffers = new Map();

// Eng yaqin VA yuqori reytingli kuryerni tanlaydi: masofa asosiy mezon, lekin reyting
// "og'irlik" (bonus) sifatida qo'shiladi — masalan 5.0 reytingli kuryer 4.0 reytinglidan
// taxminan 1 km "yaqinroq" deb hisoblanadi. Bu sof masofani ham, sifatni ham hisobga oladi.
async function findNearestCourier(lat, lng, excludeIds = []) {
  const { rows } = await pool.query(
    `SELECT id, full_name, rating,
            (6371 * acos(
              LEAST(1, GREATEST(-1,
                cos(radians($1)) * cos(radians(current_lat)) * cos(radians(current_lng) - radians($2))
                + sin(radians($1)) * sin(radians(current_lat))
              ))
            )) AS distance_km
     FROM couriers
     WHERE is_online = TRUE AND is_verified = TRUE
       AND current_lat IS NOT NULL AND current_lng IS NOT NULL
       AND NOT (id = ANY($3::bigint[]))
     ORDER BY distance_km - (COALESCE(rating, 4.5) - 4) * 0.5 ASC
     LIMIT 1`,
    [lat, lng, excludeIds]
  );
  return rows[0] || null;
}

async function assignCourierToOrder(orderId, io) {
  const { rows } = await pool.query(
    `SELECT o.id, o.offered_courier_ids, o.courier_id, o.partner_id,
            p.latitude, p.longitude, p.business_name, p.address_text AS partner_address,
            ua.latitude AS dropoff_lat, ua.longitude AS dropoff_lng, ua.address_text AS dropoff_address
     FROM orders o
     JOIN partners p ON p.id = o.partner_id
     LEFT JOIN user_addresses ua ON ua.id = o.delivery_address_id
     WHERE o.id = $1`,
    [orderId]
  );
  const order = rows[0];
  if (!order || order.courier_id) return;
  if (order.latitude == null || order.longitude == null) {
    console.warn(`[Taqsimlash] Buyurtma ${orderId}: restoran koordinatasi yo'q, taqsimlash to'xtatildi`);
    return;
  }

  const excludeIds = order.offered_courier_ids || [];
  const candidate = await findNearestCourier(order.latitude, order.longitude, excludeIds);

  if (!candidate) {
    io.to(`partner:${order.partner_id}`).emit('courier:none-available', { orderId });
    console.warn(`[Taqsimlash] Buyurtma ${orderId} uchun mos kuryer topilmadi`);
    return;
  }

  await pool.query(`UPDATE orders SET offered_courier_ids = array_append(offered_courier_ids, $1) WHERE id = $2`, [candidate.id, orderId]);

  io.to(`courier:${candidate.id}`).emit('courier:new-order', {
    orderId,
    restaurantName: order.business_name,
    distanceKm: Number(candidate.distance_km).toFixed(1),
    expiresInSeconds: OFFER_TIMEOUT_MS / 1000,
    pickup: { lat: order.latitude, lng: order.longitude, address: order.partner_address },
    dropoff: { lat: order.dropoff_lat, lng: order.dropoff_lng, address: order.dropoff_address },
  });

  console.log(`[Taqsimlash] Buyurtma ${orderId} -> kuryer ${candidate.id} (${candidate.distance_km.toFixed(1)} km)`);

  clearTimeout(activeOffers.get(orderId));
  const timeoutHandle = setTimeout(async () => {
    const { rows: check } = await pool.query(`SELECT courier_id FROM orders WHERE id = $1`, [orderId]);
    if (check[0] && !check[0].courier_id) {
      console.log(`[Taqsimlash] Kuryer ${candidate.id} javob bermadi, keyingisiga o'tilmoqda`);
      assignCourierToOrder(orderId, io);
    }
  }, OFFER_TIMEOUT_MS);
  activeOffers.set(orderId, timeoutHandle);
}

async function handleCourierRejection(orderId, io) {
  clearTimeout(activeOffers.get(orderId));
  activeOffers.delete(orderId);
  await assignCourierToOrder(orderId, io);
}

// ================================================================
// 5-B. TARIFLAR VA MASOFA HISOBI (Dostavka/Taksi/Yuk/Eshikdan-eshikgacha umumiy)
// ================================================================
function haversineKm(lat1, lng1, lat2, lng2) {
  if ([lat1, lng1, lat2, lng2].some((v) => v === null || v === undefined)) return null;
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Talab/taklif nisbatiga qarab narx multiplikatorini hisoblaydi (soddalashtirilgan "dinamik narxlash").
// Nisbat = shu turdagi faol (hali biriktirilmagan) so'rovlar soni / onlayn mos kuryerlar soni.
async function computeDemandMultiplier(serviceType) {
  try {
    let pendingCount = 0, onlineCount = 0;
    if (serviceType === 'taxi' || serviceType === 'cargo' || serviceType === 'door_to_door') {
      const field = serviceFieldByType[serviceType];
      const { rows: p } = await pool.query(
        `SELECT COUNT(*)::int AS c FROM service_requests WHERE service_type = $1 AND status = 'searching'`, [serviceType]
      );
      const { rows: o } = await pool.query(
        `SELECT COUNT(*)::int AS c FROM couriers WHERE is_online = TRUE AND is_verified = TRUE AND ${field} = TRUE`
      );
      pendingCount = p[0].c; onlineCount = o[0].c;
    } else if (serviceType === 'delivery') {
      const { rows: p } = await pool.query(`SELECT COUNT(*)::int AS c FROM orders WHERE status IN ('created','accepted') AND courier_id IS NULL`);
      const { rows: o } = await pool.query(`SELECT COUNT(*)::int AS c FROM couriers WHERE is_online = TRUE AND is_verified = TRUE`);
      pendingCount = p[0].c; onlineCount = o[0].c;
    } else {
      return 1;
    }
    if (onlineCount === 0) return pendingCount > 0 ? 1.5 : 1;
    const ratio = pendingCount / onlineCount;
    if (ratio < 0.5) return 1;
    if (ratio < 1) return 1.15;
    if (ratio < 2) return 1.3;
    return 1.5;
  } catch (err) {
    console.warn('[Narxlash] Talab multiplikatorini hisoblab bo\'lmadi:', err.message);
    return 1;
  }
}

// Berilgan xizmat turi va (ixtiyoriy) aniq tarif bo'yicha narxni hisoblaydi.
// Tarif topilmasa — xizmat turiga qarab oqilona standart narx qaytariladi (tizim to'xtab qolmasligi uchun).
async function computeFare(serviceType, tariffId, distanceKm, estimatedMinutes = 0) {
  let tariff = null;
  if (tariffId) {
    const { rows } = await pool.query(`SELECT * FROM tariffs WHERE id = $1 AND is_active = TRUE`, [tariffId]);
    tariff = rows[0] || null;
  }
  if (!tariff) {
    const { rows } = await pool.query(
      `SELECT * FROM tariffs WHERE service_type = $1 AND is_active = TRUE ORDER BY sort_order ASC LIMIT 1`,
      [serviceType]
    );
    tariff = rows[0] || null;
  }
  const multiplier = await computeDemandMultiplier(serviceType);
  if (!tariff) {
    const fallback = serviceType === 'delivery' ? 15000 : 10000;
    return { price: Math.round(fallback * multiplier), tariff: null, multiplier };
  }
  const km = distanceKm || 0;
  const raw = Number(tariff.base_fare) + Number(tariff.price_per_km) * km + Number(tariff.price_per_minute) * estimatedMinutes;
  const price = Math.max(raw, Number(tariff.minimum_fare)) * multiplier;
  return { price: Math.round(price), tariff, multiplier };
}

// ================================================================
// 5-C. XIZMAT SO'ROVLARI (Taksi / Yuk / Eshikdan-eshikgacha) — avtomatik taqsimlash
// ================================================================
const serviceFieldByType = { taxi: 'offers_taxi', cargo: 'offers_cargo', door_to_door: 'offers_door_to_door' };
const activeServiceOffers = new Map();
const SERVICE_OFFER_TIMEOUT_MS = 20 * 1000;

async function findNearestCourierForService(serviceType, lat, lng, excludeIds = [], minRating = 0) {
  const field = serviceFieldByType[serviceType];
  const { rows } = await pool.query(
    `SELECT id, full_name, rating,
            (6371 * acos(
              LEAST(1, GREATEST(-1,
                cos(radians($1)) * cos(radians(current_lat)) * cos(radians(current_lng) - radians($2))
                + sin(radians($1)) * sin(radians(current_lat))
              ))
            )) AS distance_km
     FROM couriers
     WHERE is_online = TRUE AND is_verified = TRUE AND ${field} = TRUE
       AND current_lat IS NOT NULL AND current_lng IS NOT NULL
       AND COALESCE(rating, 4.5) >= $4
       AND NOT (id = ANY($3::bigint[]))
     ORDER BY distance_km - (COALESCE(rating, 4.5) - 4) * 0.5 ASC
     LIMIT 1`,
    [lat, lng, excludeIds, minRating]
  );
  return rows[0] || null;
}

async function assignServiceRequest(requestId, io) {
  const { rows } = await pool.query(`SELECT sr.*, t.min_courier_rating FROM service_requests sr LEFT JOIN tariffs t ON t.id = sr.tariff_id WHERE sr.id = $1`, [requestId]);
  const request = rows[0];
  if (!request || request.courier_id) return;
  if (request.pickup_lat == null || request.pickup_lng == null) {
    console.warn(`[Taqsimlash] So'rov ${requestId}: olib ketish nuqtasi koordinatasi yo'q`);
    return;
  }

  const excludeIds = request.offered_courier_ids || [];
  const candidate = await findNearestCourierForService(request.service_type, request.pickup_lat, request.pickup_lng, excludeIds, request.min_courier_rating || 0);

  if (!candidate) {
    io.to(`request:${requestId}`).emit('service:none-available', { requestId });
    console.warn(`[Taqsimlash] So'rov ${requestId} uchun mos ijrochi topilmadi`);
    return;
  }

  await pool.query(`UPDATE service_requests SET offered_courier_ids = array_append(offered_courier_ids, $1) WHERE id = $2`, [candidate.id, requestId]);

  io.to(`courier:${candidate.id}`).emit('service:new-request', {
    requestId,
    serviceType: request.service_type,
    pickupAddress: request.pickup_address,
    dropoffAddress: request.dropoff_address,
    distanceKm: Number(candidate.distance_km).toFixed(1),
    estimatedPrice: request.estimated_price,
    pickup: { lat: request.pickup_lat, lng: request.pickup_lng },
    dropoff: { lat: request.dropoff_lat, lng: request.dropoff_lng },
    expiresInSeconds: SERVICE_OFFER_TIMEOUT_MS / 1000,
  });

  clearTimeout(activeServiceOffers.get(requestId));
  const handle = setTimeout(async () => {
    const { rows: check } = await pool.query(`SELECT courier_id FROM service_requests WHERE id = $1`, [requestId]);
    if (check[0] && !check[0].courier_id) assignServiceRequest(requestId, io);
  }, SERVICE_OFFER_TIMEOUT_MS);
  activeServiceOffers.set(requestId, handle);
}

async function handleServiceRequestRejection(requestId, io) {
  clearTimeout(activeServiceOffers.get(requestId));
  activeServiceOffers.delete(requestId);
  await assignServiceRequest(requestId, io);
}

// ================================================================
// 6. BUYURTMALAR
// ================================================================
async function priceItems(client, items) {
  const itemIds = items.map((i) => i.menu_item_id);
  const { rows: menuRows } = await client.query(
    `SELECT id, name, price, stock_quantity FROM menu_items WHERE id = ANY($1) AND is_available = TRUE`,
    [itemIds]
  );
  if (menuRows.length !== items.length) {
    throw Object.assign(new Error('Ba\'zi mahsulotlar mavjud emas'), { status: 400 });
  }
  const priceMap = new Map(menuRows.map((r) => [r.id, r]));
  let subtotal = 0;
  for (const item of items) {
    const menuItem = priceMap.get(item.menu_item_id);
    if (menuItem.stock_quantity !== null && menuItem.stock_quantity < item.quantity) {
      throw Object.assign(new Error(`"${menuItem.name}" dan omborda yetarli miqdor yo'q (bor: ${menuItem.stock_quantity})`), { status: 400 });
    }
    subtotal += Number(menuItem.price) * item.quantity;
  }
  return { priceMap, subtotal };
}

async function insertOrderItemsAndDeductStock(client, orderId, items, priceMap) {
  for (const item of items) {
    const menuItem = priceMap.get(item.menu_item_id);
    await client.query(
      `INSERT INTO order_items (order_id, menu_item_id, item_name, unit_price, quantity) VALUES ($1, $2, $3, $4, $5)`,
      [orderId, item.menu_item_id, menuItem.name, menuItem.price, item.quantity]
    );
    if (menuItem.stock_quantity !== null) {
      await client.query(`UPDATE menu_items SET stock_quantity = stock_quantity - $1 WHERE id = $2`, [item.quantity, item.menu_item_id]);
    }
  }
}

async function createOrder(req, res, next) {
  const client = await pool.connect();
  try {
    const userId = req.user.id;
    const { partner_id, delivery_address_id, items } = req.body;
    if (!items || items.length === 0) return res.status(400).json({ error: 'Savat bo\'sh' });

    await client.query('BEGIN');
    const { priceMap, subtotal } = await priceItems(client, items);

    const { rows: partnerRows0 } = await client.query(`SELECT latitude, longitude, business_type, commission_rate FROM partners WHERE id = $1`, [partner_id]);
    const partnerInfo = partnerRows0[0] || {};
    const isSklad = partnerInfo.business_type === 'sklad';
    // Sklad (Naложенный платёж): mijoz oldindan to'lamaydi, kuryer yetkazganda naqd oladi.
    // Boshqa hamkorlar (restoran va h.k.) uchun ham hozircha faqat naqd qo'llab-quvvatlanadi.
    const payment_method = isSklad ? 'cash_on_delivery' : 'cash';

    // Yetkazish narxini tarif bo'yicha hisoblaymiz: hamkor va yetkazish manzili orasidagi masofa asosida
    const { rows: addrRows } = await client.query(`SELECT latitude, longitude FROM user_addresses WHERE id = $1`, [delivery_address_id]);
    const distanceKm = haversineKm(
      partnerInfo.latitude, partnerInfo.longitude,
      addrRows[0]?.latitude, addrRows[0]?.longitude
    );
    const { price: deliveryFee } = await computeFare(isSklad ? 'sklad' : 'delivery', null, distanceKm || 3); // koordinata yo'q bo'lsa ~3km deb hisoblanadi
    const total = subtotal + deliveryFee;

    const commissionRate = partnerInfo.commission_rate || 10;
    const partnerCommission = (subtotal * commissionRate) / 100;
    const codAmountDue = isSklad ? subtotal : 0;

    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (user_id, partner_id, delivery_address_id, status, subtotal, delivery_fee, total_amount, payment_method, partner_commission, source, cod_amount_due_to_partner)
       VALUES ($1, $2, $3, 'created', $4, $5, $6, $7, $8, 'app', $9) RETURNING id`,
      [userId, partner_id, delivery_address_id, subtotal, deliveryFee, total, payment_method, partnerCommission, codAmountDue]
    );
    const orderId = orderRows[0].id;
    await insertOrderItemsAndDeductStock(client, orderId, items, priceMap);
    await client.query('COMMIT');

    req.io.to(`partner:${partner_id}`).emit('order:new', { orderId, subtotal, total });
    res.status(201).json({ success: true, orderId, total, payment_method });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
}

async function createManualOrder(req, res, next) {
  const client = await pool.connect();
  try {
    const partnerId = req.user.id;
    const { customer_name, customer_phone, manual_address_text, items } = req.body;
    if (!items || items.length === 0) return res.status(400).json({ error: 'Mahsulotlar tanlanmagan' });
    if (!customer_name) return res.status(400).json({ error: 'Mijoz ismi kiritilishi kerak' });

    await client.query('BEGIN');
    const { priceMap, subtotal } = await priceItems(client, items);
    const { price: deliveryFee } = await computeFare('delivery', null, 3); // qo'lda kiritilgan manzilda aniq masofa yo'q — o'rtacha 3km deb hisoblanadi
    const total = subtotal + deliveryFee;

    const { rows: partnerRows } = await client.query(`SELECT commission_rate FROM partners WHERE id = $1`, [partnerId]);
    const commissionRate = partnerRows[0]?.commission_rate || 10;
    const partnerCommission = (subtotal * commissionRate) / 100;

    const { rows: orderRows } = await client.query(
      `INSERT INTO orders (partner_id, customer_name, customer_phone, manual_address_text, status, subtotal, delivery_fee, total_amount, payment_method, partner_commission, source, accepted_at)
       VALUES ($1, $2, $3, $4, 'accepted_by_partner', $5, $6, $7, 'cash', $8, 'partner_manual', NOW()) RETURNING id`,
      [partnerId, customer_name, customer_phone || null, manual_address_text || null, subtotal, deliveryFee, total, partnerCommission]
    );
    const orderId = orderRows[0].id;
    await insertOrderItemsAndDeductStock(client, orderId, items, priceMap);
    await client.query('COMMIT');
    res.status(201).json({ success: true, orderId, total });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
}

async function updateOrderItems(req, res, next) {
  const client = await pool.connect();
  try {
    const partnerId = req.user.id;
    const { id } = req.params;
    const { items } = req.body;
    if (!items || items.length === 0) return res.status(400).json({ error: 'Mahsulotlar tanlanmagan' });

    await client.query('BEGIN');
    const { rows: orderRows } = await client.query(`SELECT * FROM orders WHERE id = $1 AND partner_id = $2 FOR UPDATE`, [id, partnerId]);
    const order = orderRows[0];
    if (!order) throw Object.assign(new Error('Buyurtma topilmadi'), { status: 404 });
    if (!['created', 'accepted_by_partner', 'preparing'].includes(order.status)) {
      throw Object.assign(new Error('Buyurtma "tayyor" belgilangandan keyin tarkibini o\'zgartirib bo\'lmaydi'), { status: 400 });
    }

    const { rows: oldItems } = await client.query(`SELECT menu_item_id, quantity FROM order_items WHERE order_id = $1`, [id]);
    for (const oldItem of oldItems) {
      await client.query(`UPDATE menu_items SET stock_quantity = stock_quantity + $1 WHERE id = $2 AND stock_quantity IS NOT NULL`, [oldItem.quantity, oldItem.menu_item_id]);
    }
    await client.query(`DELETE FROM order_items WHERE order_id = $1`, [id]);

    const { priceMap, subtotal } = await priceItems(client, items);
    const total = subtotal + Number(order.delivery_fee);
    const commissionRate = (Number(order.partner_commission) / (Number(order.subtotal) || 1)) * 100 || 10;
    const partnerCommission = (subtotal * commissionRate) / 100;

    await client.query(`UPDATE orders SET subtotal = $1, total_amount = $2, partner_commission = $3 WHERE id = $4`, [subtotal, total, partnerCommission, id]);
    await insertOrderItemsAndDeductStock(client, id, items, priceMap);
    await client.query('COMMIT');

    req.io.to(`order:${id}`).emit('order:items-updated', { orderId: id, subtotal, total });
    res.json({ success: true, subtotal, total });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
}

async function getOrder(req, res, next) {
  try {
    const { id } = req.params;
    const { rows } = await pool.query(
      `SELECT o.*, json_agg(oi.*) AS items FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id WHERE o.id = $1 GROUP BY o.id`,
      [id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
}

async function updateOrderStatus(req, res, next) {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const { status } = req.body;
    const timestampColumn = { accepted_by_partner: 'accepted_at', ready: 'ready_at', picked_up: 'picked_up_at', delivered: 'delivered_at' }[status];

    await client.query('BEGIN');
    const query = timestampColumn
      ? `UPDATE orders SET status = $1, ${timestampColumn} = NOW() WHERE id = $2 RETURNING *`
      : `UPDATE orders SET status = $1 WHERE id = $2 RETURNING *`;
    const { rows } = await client.query(query, [status, id]);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Buyurtma topilmadi' });
    }
    const order = rows[0];

    if (status === 'delivered') {
      if (order.partner_id && order.partner_commission) {
        await client.query(`UPDATE partners SET balance = balance + $1 WHERE id = $2`, [order.partner_commission, order.partner_id]);
      }
      if (order.courier_id) {
        const { rows: courierRows } = await client.query(`SELECT commission_rate FROM couriers WHERE id = $1`, [order.courier_id]);
        const courierCommissionRate = courierRows[0]?.commission_rate ?? 10;
        const courierCommission = (Number(order.delivery_fee) * courierCommissionRate) / 100;
        await client.query(`UPDATE orders SET courier_commission = $1 WHERE id = $2`, [courierCommission, id]);
        await client.query(`UPDATE couriers SET balance = balance + $1 WHERE id = $2`, [courierCommission, order.courier_id]);
      }
    }

    await client.query('COMMIT');
    req.io.to(`order:${id}`).emit('order:status', { orderId: id, status });
    if (status === 'ready') {
      assignCourierToOrder(id, req.io).catch((err) => console.error('[Taqsimlash] Xato:', err));
    }
    res.json({ success: true, order });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
}

// ================================================================
// 7. ROUTER'LAR
// ================================================================
const authRouter = express.Router();
authRouter.post('/register', registerClient);
authRouter.post('/register-courier', upload.fields([
  { name: 'id_document_photo', maxCount: 1 }, { name: 'selfie_photo', maxCount: 1 },
  { name: 'driver_license_photo', maxCount: 1 }, { name: 'vehicle_photo', maxCount: 1 },
]), registerCourier);
authRouter.post('/register-partner', upload.fields([
  { name: 'owner_passport_photo', maxCount: 1 }, { name: 'business_license_photo', maxCount: 1 }, { name: 'storefront_photo', maxCount: 1 },
]), registerPartner);
authRouter.post('/login', login);
authRouter.post('/google', oauthLoginHandler('google'));
authRouter.post('/telegram', oauthLoginHandler('telegram'));

const clientRouter = express.Router();
clientRouter.use(authenticate, requireRole('user'));
clientRouter.get('/me', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT id, phone_number, full_name, region, district FROM users WHERE id = $1`, [req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});
clientRouter.patch('/me', async (req, res, next) => {
  try {
    const { full_name } = req.body;
    if (!full_name) return res.status(400).json({ error: 'full_name majburiy' });
    const { rows } = await pool.query(`UPDATE users SET full_name = $1 WHERE id = $2 RETURNING id, phone_number, full_name`, [full_name, req.user.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
clientRouter.get('/partners', async (req, res, next) => {
  try {
    const { region, district } = req.query;
    const { rows } = await pool.query(
      `SELECT id, business_name, business_type, logo_url, rating FROM partners WHERE is_active = TRUE AND is_open = TRUE AND region = $1 AND district = $2`,
      [region, district]
    );
    res.json(rows);
  } catch (err) { next(err); }
});
clientRouter.get('/partners/:id/menu', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT mi.*, mc.name AS category_name FROM menu_items mi LEFT JOIN menu_categories mc ON mc.id = mi.category_id
       WHERE mi.partner_id = $1 AND mi.is_available = TRUE ORDER BY mc.sort_order, mi.name`,
      [req.params.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});
clientRouter.get('/addresses', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM user_addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC`, [req.user.id]);
    res.json(rows);
  } catch (err) { next(err); }
});
clientRouter.post('/addresses', async (req, res, next) => {
  try {
    const { title, address_text, latitude, longitude } = req.body;
    if (!address_text) return res.status(400).json({ error: 'address_text majburiy' });
    const { rows } = await pool.query(
      `INSERT INTO user_addresses (user_id, title, address_text, latitude, longitude) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [req.user.id, title || 'Manzil', address_text, latitude || null, longitude || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});
clientRouter.delete('/addresses/:id', async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM user_addresses WHERE id = $1 AND user_id = $2`, [req.params.id, req.user.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});
clientRouter.get('/orders', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT o.id, o.status, o.total_amount, o.created_at, p.business_name AS partner_name
       FROM orders o LEFT JOIN partners p ON p.id = o.partner_id WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 100`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});
clientRouter.post('/orders', createOrder);
clientRouter.get('/orders/:id', getOrder);

// ---- Xizmat tanlash (Taksi / Yuk / Eshikdan-eshikgacha) ----
// Faol tariflar ro'yxati — mijoz ilovasida xizmat/tarif tanlashda ishlatiladi
clientRouter.get('/tariffs', async (req, res, next) => {
  try {
    const { service_type } = req.query;
    const { rows } = await pool.query(
      `SELECT * FROM tariffs WHERE is_active = TRUE AND ($1::text IS NULL OR service_type = $1) ORDER BY service_type, sort_order`,
      [service_type || null]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// Narxni oldindan hisoblash (mijoz "Chaqirish" bosishdan oldin narxni ko'rishi uchun)
clientRouter.post('/estimate-fare', async (req, res, next) => {
  try {
    const { service_type, tariff_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng } = req.body;
    const distanceKm = haversineKm(pickup_lat, pickup_lng, dropoff_lat, dropoff_lng);
    const { price, tariff, multiplier } = await computeFare(service_type, tariff_id, distanceKm || 0);
    res.json({ price, distance_km: distanceKm, tariff, demand_multiplier: multiplier });
  } catch (err) { next(err); }
});

// Taksi / Yuk / Eshikdan-eshikgacha so'rovini yaratish
clientRouter.post('/service-requests', async (req, res, next) => {
  try {
    const {
      service_type, tariff_id, pickup_address, pickup_lat, pickup_lng,
      dropoff_address, dropoff_lat, dropoff_lng, notes,
    } = req.body;

    if (!['taxi', 'cargo', 'door_to_door'].includes(service_type)) {
      return res.status(400).json({ error: 'service_type noto\'g\'ri' });
    }
    if (!pickup_address || !dropoff_address) {
      return res.status(400).json({ error: 'pickup_address va dropoff_address majburiy' });
    }

    const distanceKm = haversineKm(pickup_lat, pickup_lng, dropoff_lat, dropoff_lng);
    const { price } = await computeFare(service_type, tariff_id, distanceKm || 0);

    const { rows } = await pool.query(
      `INSERT INTO service_requests
        (service_type, user_id, tariff_id, pickup_address, pickup_lat, pickup_lng,
         dropoff_address, dropoff_lat, dropoff_lng, distance_km, estimated_price, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [service_type, req.user.id, tariff_id || null, pickup_address, pickup_lat || null, pickup_lng || null,
       dropoff_address, dropoff_lat || null, dropoff_lng || null, distanceKm, price, notes || null]
    );
    const requestId = rows[0].id;

    assignServiceRequest(requestId, req.io).catch((err) => console.error('[Taqsimlash] Xato:', err));
    res.status(201).json({ success: true, requestId, estimated_price: price, distance_km: distanceKm });
  } catch (err) { next(err); }
});

// Foydalanuvchining barcha taksi/yuk/eshikdan-eshikgacha so'rovlari tarixi
clientRouter.get('/service-requests', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT sr.*, c.full_name AS courier_name, c.phone_number AS courier_phone
       FROM service_requests sr LEFT JOIN couriers c ON c.id = sr.courier_id
       WHERE sr.user_id = $1 ORDER BY sr.created_at DESC LIMIT 100`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

clientRouter.get('/service-requests/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM service_requests WHERE id = $1 AND user_id = $2`, [req.params.id, req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

clientRouter.post('/service-requests/:id/cancel', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE service_requests SET status = 'cancelled', cancelled_reason = $1 WHERE id = $2 AND user_id = $3 RETURNING *`,
      [req.body.reason || 'Mijoz tomonidan bekor qilindi', req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Topilmadi' });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// ---- Shaharlararo safarlar (20 km dan uzoq yo'nalishlar) ----
// Qidirish: qayerdan, qayerga, qaysi sanada — faqat bo'sh o'rindig'i bor, faol e'lonlar
clientRouter.get('/intercity-trips', async (req, res, next) => {
  try {
    const { from_region, to_region, date } = req.query;
    const { rows } = await pool.query(
      `SELECT t.*, c.full_name AS courier_name, c.rating AS courier_rating, c.vehicle_plate_number, c.phone_number AS courier_phone
       FROM intercity_trips t
       JOIN couriers c ON c.id = t.courier_id
       WHERE t.status = 'active' AND t.available_seats > 0
         AND ($1::text IS NULL OR t.from_region = $1)
         AND ($2::text IS NULL OR t.to_region = $2)
         AND ($3::date IS NULL OR t.departure_time::date = $3::date)
         AND t.departure_time > NOW()
       ORDER BY t.departure_time ASC`,
      [from_region || null, to_region || null, date || null]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

clientRouter.get('/intercity-trips/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.*, c.full_name AS courier_name, c.rating AS courier_rating, c.vehicle_plate_number, c.phone_number AS courier_phone
       FROM intercity_trips t JOIN couriers c ON c.id = t.courier_id WHERE t.id = $1`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Safar topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// O'rindiq band qilish (manzil/vaqt izohi bilan) — bir nechta o'rindiq birdek band qilinishi mumkin
clientRouter.post('/intercity-trips/:id/book', async (req, res, next) => {
  const client = await pool.connect();
  try {
    const { seats, pickup_note } = req.body;
    const seatsBooked = Number(seats) || 1;
    if (seatsBooked < 1 || seatsBooked > 8) return res.status(400).json({ error: 'O\'rindiqlar soni 1 dan 8 gacha bo\'lishi kerak' });

    await client.query('BEGIN');
    const { rows: tripRows } = await client.query(
      `SELECT * FROM intercity_trips WHERE id = $1 FOR UPDATE`, [req.params.id]
    );
    if (tripRows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Safar topilmadi' }); }
    const trip = tripRows[0];
    if (trip.status !== 'active') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Bu safar endi mavjud emas' }); }
    if (trip.available_seats < seatsBooked) { await client.query('ROLLBACK'); return res.status(409).json({ error: `Faqat ${trip.available_seats} ta bo'sh o'rindiq qoldi` }); }

    const totalPrice = Number(trip.price_per_seat) * seatsBooked;
    const { rows: bookingRows } = await client.query(
      `INSERT INTO intercity_bookings (trip_id, user_id, seats_booked, pickup_note, total_price)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [trip.id, req.user.id, seatsBooked, pickup_note || null, totalPrice]
    );

    const newAvailable = trip.available_seats - seatsBooked;
    await client.query(
      `UPDATE intercity_trips SET available_seats = $1, status = $2 WHERE id = $3`,
      [newAvailable, newAvailable === 0 ? 'full' : 'active', trip.id]
    );
    await client.query('COMMIT');

    req.io.to(`courier:${trip.courier_id}`).emit('intercity:new-booking', { trip_id: trip.id, seats: seatsBooked });
    res.status(201).json({ success: true, booking: bookingRows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

clientRouter.get('/intercity-bookings/my', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT b.*, t.from_region, t.from_address_text, t.to_region, t.to_address_text, t.departure_time,
              c.full_name AS courier_name, c.phone_number AS courier_phone, c.vehicle_plate_number
       FROM intercity_bookings b
       JOIN intercity_trips t ON t.id = b.trip_id
       JOIN couriers c ON c.id = t.courier_id
       WHERE b.user_id = $1 ORDER BY t.departure_time DESC`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

clientRouter.post('/intercity-bookings/:id/cancel', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM intercity_bookings WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [req.params.id, req.user.id]
    );
    if (rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Topilmadi' }); }
    const booking = rows[0];
    if (booking.status !== 'booked') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Bu bandlov endi bekor qilinmaydi' }); }

    await client.query(
      `UPDATE intercity_bookings SET status = 'cancelled', cancelled_reason = $1 WHERE id = $2`,
      [req.body.reason || 'Mijoz tomonidan bekor qilindi', booking.id]
    );
    await client.query(
      `UPDATE intercity_trips SET available_seats = available_seats + $1, status = 'active' WHERE id = $2 AND status != 'cancelled'`,
      [booking.seats_booked, booking.trip_id]
    );
    await client.query('COMMIT');
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

const courierRouter = express.Router();
courierRouter.use(authenticate, requireRole('courier'));
courierRouter.get('/me', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM couriers WHERE id = $1`, [req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});
courierRouter.post('/profile', upload.fields([
  { name: 'id_document_photo', maxCount: 1 }, { name: 'selfie_photo', maxCount: 1 },
  { name: 'driver_license_photo', maxCount: 1 }, { name: 'vehicle_photo', maxCount: 1 },
]), async (req, res, next) => {
  try {
    const { full_name, birth_date, vehicle_type, region, district, id_document_number, driver_license_number, vehicle_plate_number } = req.body;
    if (!full_name || !vehicle_type || !id_document_number) return res.status(400).json({ error: 'full_name, vehicle_type va id_document_number majburiy' });
    if (['moto', 'car'].includes(vehicle_type) && !driver_license_number) return res.status(400).json({ error: 'Moto/avto kuryer uchun haydovchilik guvohnomasi raqami majburiy' });

    const fileUrl = (field) => req.files?.[field]?.[0] ? `/uploads/${req.files[field][0].filename}` : null;
    const { rows: settingsRows } = await pool.query(`SELECT auto_approve_couriers FROM platform_settings WHERE id = 1`);
    const autoApprove = settingsRows[0]?.auto_approve_couriers || false;

    const { rows } = await pool.query(
      `UPDATE couriers SET full_name=$1, birth_date=$2, vehicle_type=$3, region=$4, district=$5, id_document_number=$6,
         id_document_photo_url=COALESCE($7,id_document_photo_url), selfie_photo_url=COALESCE($8,selfie_photo_url),
         driver_license_number=$9, driver_license_photo_url=COALESCE($10,driver_license_photo_url),
         vehicle_plate_number=$11, vehicle_photo_url=COALESCE($12,vehicle_photo_url),
         verification_status=$13, is_verified=$14, rejection_reason=NULL WHERE id=$15 RETURNING *`,
      [full_name, birth_date || null, vehicle_type, region || null, district || null, id_document_number,
       fileUrl('id_document_photo'), fileUrl('selfie_photo'), driver_license_number || null, fileUrl('driver_license_photo'),
       vehicle_plate_number || null, fileUrl('vehicle_photo'), autoApprove ? 'approved' : 'pending', autoApprove, req.user.id]
    );
    res.json({ success: true, courier: rows[0] });
  } catch (err) { next(err); }
});
courierRouter.get('/balance', async (req, res, next) => {
  try {
    const { rows: courierRows } = await pool.query(`SELECT balance, commission_rate FROM couriers WHERE id = $1`, [req.user.id]);
    const { rows: orders } = await pool.query(
      `SELECT id, delivery_fee, courier_commission, delivered_at FROM orders WHERE courier_id = $1 AND status = 'delivered' ORDER BY delivered_at DESC LIMIT 100`,
      [req.user.id]
    );
    res.json({ balance: courierRows[0]?.balance ?? 0, commission_rate: courierRows[0]?.commission_rate ?? 0, orders });
  } catch (err) { next(err); }
});

// ---- Sklad (Naложенный платёж / COD): kuryer qo'lida turgan, sotuvchiga hali topshirilmagan naqd pul ----
courierRouter.get('/cod-summary', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT o.id, o.subtotal, o.cod_amount_due_to_partner, o.delivered_at, p.business_name AS partner_name, p.owner_phone AS partner_phone
       FROM orders o JOIN partners p ON p.id = o.partner_id
       WHERE o.courier_id = $1 AND o.payment_method = 'cash_on_delivery' AND o.status = 'delivered' AND o.cod_settled = FALSE
       ORDER BY o.delivered_at ASC`,
      [req.user.id]
    );
    const totalOwed = rows.reduce((sum, r) => sum + Number(r.cod_amount_due_to_partner), 0);
    res.json({ total_owed: totalOwed, orders: rows });
  } catch (err) { next(err); }
});

// Kuryer sotuvchiga naqd pulni qo'lda topshirganini belgilaydi (sotuvchi tasdiqlagach yakunlanadi)
courierRouter.post('/orders/:id/mark-cod-handed', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE orders SET cod_settled = TRUE, cod_settled_at = NOW()
       WHERE id = $1 AND courier_id = $2 AND payment_method = 'cash_on_delivery' RETURNING *`,
      [req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    res.json({ success: true });
  } catch (err) { next(err); }
});

courierRouter.patch('/status', async (req, res, next) => {
  try {
    await pool.query(`UPDATE couriers SET is_online = $1 WHERE id = $2`, [req.body.is_online, req.user.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});
courierRouter.patch('/location', async (req, res, next) => {
  try {
    const { latitude, longitude, order_id } = req.body;
    await pool.query(`UPDATE couriers SET current_lat=$1, current_lng=$2, location_updated_at=NOW() WHERE id=$3`, [latitude, longitude, req.user.id]);
    if (order_id) {
      await pool.query(`INSERT INTO courier_location_history (courier_id, order_id, latitude, longitude) VALUES ($1,$2,$3,$4)`, [req.user.id, order_id, latitude, longitude]);
      req.io.to(`order:${order_id}`).emit('courier:location', { latitude, longitude });
    }
    res.json({ success: true });
  } catch (err) { next(err); }
});
courierRouter.post('/orders/:id/accept', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE orders SET courier_id=$1, status='courier_assigned' WHERE id=$2 AND courier_id IS NULL RETURNING *`, [req.user.id, req.params.id]);
    if (rows.length === 0) return res.status(409).json({ error: 'Buyurtma allaqachon boshqa kuryerga tayinlangan' });
    req.io.to(`order:${req.params.id}`).emit('order:status', { status: 'courier_assigned' });
    res.json({ success: true, order: rows[0] });
  } catch (err) { next(err); }
});
courierRouter.post('/orders/:id/reject', async (req, res, next) => {
  try {
    await handleCourierRejection(req.params.id, req.io);
    res.json({ success: true });
  } catch (err) { next(err); }
});
courierRouter.post('/orders/:id/picked-up', (req, res, next) => { req.body.status = 'picked_up'; updateOrderStatus(req, res, next); });
courierRouter.post('/orders/:id/delivered', (req, res, next) => { req.body.status = 'delivered'; updateOrderStatus(req, res, next); });
courierRouter.get('/orders/:id', getOrder);

// Qaysi xizmatlarni bajarishga tayyorligini yoqish/o'chirish (Dostavka/Taksi/Yuk/Eshikdan-eshikgacha)
courierRouter.patch('/services', async (req, res, next) => {
  try {
    const { offers_delivery, offers_taxi, offers_cargo, offers_door_to_door } = req.body;
    const { rows } = await pool.query(
      `UPDATE couriers SET
         offers_delivery = COALESCE($1, offers_delivery),
         offers_taxi = COALESCE($2, offers_taxi),
         offers_cargo = COALESCE($3, offers_cargo),
         offers_door_to_door = COALESCE($4, offers_door_to_door)
       WHERE id = $5
       RETURNING offers_delivery, offers_taxi, offers_cargo, offers_door_to_door`,
      [offers_delivery, offers_taxi, offers_cargo, offers_door_to_door, req.user.id]
    );
    res.json({ success: true, ...rows[0] });
  } catch (err) { next(err); }
});

// ---- Taksi / Yuk / Eshikdan-eshikgacha so'rovlari ----
courierRouter.post('/service-requests/:id/accept', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE service_requests SET courier_id = $1, status = 'courier_assigned' WHERE id = $2 AND courier_id IS NULL RETURNING *`,
      [req.user.id, req.params.id]
    );
    if (rows.length === 0) return res.status(409).json({ error: 'So\'rov allaqachon boshqa ijrochiga tayinlangan' });
    req.io.to(`request:${req.params.id}`).emit('service:status', { requestId: req.params.id, status: 'courier_assigned' });
    res.json({ success: true, request: rows[0] });
  } catch (err) { next(err); }
});

courierRouter.post('/service-requests/:id/reject', async (req, res, next) => {
  try {
    await handleServiceRequestRejection(req.params.id, req.io);
    res.json({ success: true });
  } catch (err) { next(err); }
});

async function updateServiceRequestStatus(req, res, next, status) {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    const timestampColumn = { picked_up: 'picked_up_at', delivered: 'delivered_at' }[status];
    await client.query('BEGIN');
    const query = timestampColumn
      ? `UPDATE service_requests SET status = $1, ${timestampColumn} = NOW() WHERE id = $2 RETURNING *`
      : `UPDATE service_requests SET status = $1 WHERE id = $2 RETURNING *`;
    const { rows } = await client.query(query, [status, id]);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'So\'rov topilmadi' });
    }
    const request = rows[0];

    if (status === 'delivered' && request.courier_id) {
      const finalPrice = request.estimated_price;
      const { rows: courierRows } = await client.query(`SELECT commission_rate FROM couriers WHERE id = $1`, [request.courier_id]);
      const rate = courierRows[0]?.commission_rate ?? 10;
      const commission = Math.round((Number(finalPrice) * rate) / 100);
      await client.query(`UPDATE service_requests SET final_price = $1, courier_commission = $2 WHERE id = $3`, [finalPrice, commission, id]);
      await client.query(`UPDATE couriers SET balance = balance + $1 WHERE id = $2`, [commission, request.courier_id]);
    }

    await client.query('COMMIT');
    req.io.to(`request:${id}`).emit('service:status', { requestId: id, status });
    res.json({ success: true, request });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
}
courierRouter.post('/service-requests/:id/picked-up', (req, res, next) => updateServiceRequestStatus(req, res, next, 'picked_up'));
courierRouter.post('/service-requests/:id/delivered', (req, res, next) => updateServiceRequestStatus(req, res, next, 'delivered'));
courierRouter.get('/service-requests/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM service_requests WHERE id = $1`, [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ---- Shaharlararo safarlar (haydovchi tomonidan e'lon qilinadi) ----
// Faqat moto/avtomobil kuryerlari safar e'lon qila oladi (odam va yuk sig'dirish uchun).
courierRouter.post('/intercity-trips', async (req, res, next) => {
  try {
    const {
      from_region, from_district, from_address_text, from_lat, from_lng,
      to_region, to_district, to_address_text, to_lat, to_lng,
      departure_time, total_seats, price_per_seat, notes,
    } = req.body;

    if (!from_region || !from_address_text || !to_region || !to_address_text || !departure_time || !total_seats || !price_per_seat) {
      return res.status(400).json({
        error: 'from_region, from_address_text, to_region, to_address_text, departure_time, total_seats va price_per_seat majburiy',
      });
    }
    if (new Date(departure_time) <= new Date()) {
      return res.status(400).json({ error: 'Jo\'nash vaqti kelajakda bo\'lishi kerak' });
    }
    const seats = Number(total_seats);
    if (!Number.isInteger(seats) || seats < 1 || seats > 8) {
      return res.status(400).json({ error: 'O\'rindiqlar soni 1 dan 8 gacha bo\'lishi kerak' });
    }

    const { rows: courierRows } = await pool.query(`SELECT vehicle_type FROM couriers WHERE id = $1`, [req.user.id]);
    const vehicleType = courierRows[0]?.vehicle_type;
    if (!['car', 'moto'].includes(vehicleType)) {
      return res.status(403).json({ error: 'Shaharlararo safar faqat avtomobil/moto kuryerlari uchun mavjud' });
    }

    const distanceKm = haversineKm(from_lat, from_lng, to_lat, to_lng);

    const { rows } = await pool.query(
      `INSERT INTO intercity_trips
        (courier_id, from_region, from_district, from_address_text, from_lat, from_lng,
         to_region, to_district, to_address_text, to_lat, to_lng, distance_km,
         departure_time, total_seats, available_seats, price_per_seat, vehicle_type, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15,$16,$17) RETURNING *`,
      [req.user.id, from_region, from_district || null, from_address_text, from_lat || null, from_lng || null,
       to_region, to_district || null, to_address_text, to_lat || null, to_lng || null, distanceKm || null,
       departure_time, seats, price_per_seat, vehicleType, notes || null]
    );
    res.status(201).json({ success: true, trip: rows[0] });
  } catch (err) { next(err); }
});

courierRouter.get('/intercity-trips/my', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM intercity_trips WHERE courier_id = $1 ORDER BY departure_time DESC`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

courierRouter.get('/intercity-trips/:id/bookings', async (req, res, next) => {
  try {
    const { rows: tripRows } = await pool.query(`SELECT id FROM intercity_trips WHERE id = $1 AND courier_id = $2`, [req.params.id, req.user.id]);
    if (tripRows.length === 0) return res.status(404).json({ error: 'Safar topilmadi' });

    const { rows } = await pool.query(
      `SELECT b.*, u.full_name AS passenger_name, u.phone_number AS passenger_phone
       FROM intercity_bookings b JOIN users u ON u.id = b.user_id
       WHERE b.trip_id = $1 AND b.status = 'booked' ORDER BY b.created_at ASC`,
      [req.params.id]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

courierRouter.post('/intercity-trips/:id/cancel', async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM intercity_trips WHERE id = $1 AND courier_id = $2 FOR UPDATE`,
      [req.params.id, req.user.id]
    );
    if (rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Safar topilmadi' }); }
    if (rows[0].status === 'cancelled') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Bu safar allaqachon bekor qilingan' }); }

    await client.query(`UPDATE intercity_trips SET status = 'cancelled' WHERE id = $1`, [req.params.id]);
    await client.query(
      `UPDATE intercity_bookings SET status = 'cancelled', cancelled_reason = 'Haydovchi safarni bekor qildi' WHERE trip_id = $1 AND status = 'booked'`,
      [req.params.id]
    );
    await client.query('COMMIT');

    req.io.emit('intercity:trip-cancelled', { trip_id: Number(req.params.id) });
    res.json({ success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

const partnerRouter = express.Router();
partnerRouter.use(authenticate, requireRole('partner'));
partnerRouter.get('/me', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM partners WHERE id = $1`, [req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});
partnerRouter.post('/profile', upload.fields([
  { name: 'owner_passport_photo', maxCount: 1 }, { name: 'business_license_photo', maxCount: 1 }, { name: 'storefront_photo', maxCount: 1 },
]), async (req, res, next) => {
  try {
    const { business_name, business_type, region, district, address_text, owner_full_name, owner_passport_number, business_license_number } = req.body;
    if (!business_name || !business_type || !owner_full_name || !owner_passport_number || !business_license_number) {
      return res.status(400).json({ error: 'business_name, business_type, owner_full_name, owner_passport_number, business_license_number majburiy' });
    }
    const fileUrl = (field) => req.files?.[field]?.[0] ? `/uploads/${req.files[field][0].filename}` : null;
    const { rows: settingsRows } = await pool.query(`SELECT auto_approve_partners FROM platform_settings WHERE id = 1`);
    const autoApprove = settingsRows[0]?.auto_approve_partners || false;

    const { rows } = await pool.query(
      `UPDATE partners SET business_name=$1, business_type=$2, region=$3, district=$4, address_text=$5,
         owner_full_name=$6, owner_passport_number=$7, owner_passport_photo_url=COALESCE($8,owner_passport_photo_url),
         business_license_number=$9, business_license_photo_url=COALESCE($10,business_license_photo_url),
         storefront_photo_url=COALESCE($11,storefront_photo_url), verification_status=$12, is_active=$13, rejection_reason=NULL
       WHERE id=$14 RETURNING *`,
      [business_name, business_type, region || null, district || null, address_text || null, owner_full_name, owner_passport_number,
       fileUrl('owner_passport_photo'), business_license_number, fileUrl('business_license_photo'), fileUrl('storefront_photo'),
       autoApprove ? 'approved' : 'pending', autoApprove, req.user.id]
    );
    res.json({ success: true, partner: rows[0] });
  } catch (err) { next(err); }
});
partnerRouter.patch('/shift', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE partners SET is_open = $1 WHERE id = $2 RETURNING is_open`, [req.body.is_open, req.user.id]);
    res.json({ success: true, is_open: rows[0]?.is_open });
  } catch (err) { next(err); }
});
partnerRouter.post('/upload-image', upload.single('image'), (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Rasm topilmadi' });
    res.json({ url: `/uploads/${req.file.filename}` });
  } catch (err) { next(err); }
});
partnerRouter.get('/menu', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM menu_items WHERE partner_id = $1 ORDER BY created_at DESC`, [req.user.id]);
    res.json(rows);
  } catch (err) { next(err); }
});
partnerRouter.post('/menu-items', async (req, res, next) => {
  try {
    const { name, description, price, category_id, prep_time_min, image_url, stock_quantity, size_label } = req.body;
    if (!name || price == null) return res.status(400).json({ error: 'name va price majburiy' });
    const { rows } = await pool.query(
      `INSERT INTO menu_items (partner_id, category_id, name, description, price, prep_time_min, image_url, stock_quantity, size_label)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [req.user.id, category_id || null, name, description || null, price, prep_time_min || 15, image_url || null, stock_quantity ?? null, size_label || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});
partnerRouter.patch('/menu-items/:id', async (req, res, next) => {
  try {
    const { name, description, price, is_available, image_url, stock_quantity, size_label } = req.body;
    const { rows } = await pool.query(
      `UPDATE menu_items SET name=COALESCE($1,name), description=COALESCE($2,description), price=COALESCE($3,price),
         is_available=COALESCE($4,is_available), image_url=COALESCE($5,image_url), stock_quantity=COALESCE($6,stock_quantity),
         size_label=COALESCE($7,size_label) WHERE id=$8 AND partner_id=$9 RETURNING *`,
      [name, description, price, is_available, image_url, stock_quantity, size_label, req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Mahsulot topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});
partnerRouter.delete('/menu-items/:id', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`DELETE FROM menu_items WHERE id = $1 AND partner_id = $2 RETURNING id`, [req.params.id, req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Mahsulot topilmadi' });
    res.json({ success: true });
  } catch (err) { next(err); }
});
partnerRouter.get('/balance', async (req, res, next) => {
  try {
    const { rows: partnerRows } = await pool.query(`SELECT balance, commission_rate FROM partners WHERE id = $1`, [req.user.id]);
    const { rows: orders } = await pool.query(
      `SELECT id, total_amount, partner_commission, delivered_at FROM orders WHERE partner_id = $1 AND status = 'delivered' ORDER BY delivered_at DESC LIMIT 100`,
      [req.user.id]
    );
    res.json({ balance: partnerRows[0]?.balance ?? 0, commission_rate: partnerRows[0]?.commission_rate ?? 0, orders });
  } catch (err) { next(err); }
});

// ---- Sklad (Naложенный платёж / COD): hali kuryerdan olinmagan naqd pul ro'yxati ----
partnerRouter.get('/cod-summary', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT o.id, o.subtotal, o.cod_amount_due_to_partner, o.cod_settled, o.delivered_at,
              c.full_name AS courier_name, c.phone_number AS courier_phone
       FROM orders o LEFT JOIN couriers c ON c.id = o.courier_id
       WHERE o.partner_id = $1 AND o.payment_method = 'cash_on_delivery' AND o.status = 'delivered'
       ORDER BY o.delivered_at DESC LIMIT 100`,
      [req.user.id]
    );
    const pending = rows.filter(r => !r.cod_settled);
    const totalPending = pending.reduce((sum, r) => sum + Number(r.cod_amount_due_to_partner), 0);
    res.json({ total_pending: totalPending, orders: rows });
  } catch (err) { next(err); }
});

// Sotuvchi kuryerdan naqd pulni qo'lga olganini tasdiqlaydi
partnerRouter.post('/orders/:id/confirm-cod-received', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE orders SET cod_settled = TRUE, cod_settled_at = NOW()
       WHERE id = $1 AND partner_id = $2 AND payment_method = 'cash_on_delivery' RETURNING *`,
      [req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Buyurtma topilmadi' });
    res.json({ success: true });
  } catch (err) { next(err); }
});

partnerRouter.get('/orders', async (req, res, next) => {
  try {
    const { status } = req.query;
    const { rows } = await pool.query(
      `SELECT o.*, COALESCE(json_agg(oi.*) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
       FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
       WHERE o.partner_id = $1 AND ($2::text IS NULL OR o.status = $2) GROUP BY o.id ORDER BY o.created_at DESC`,
      [req.user.id, status || null]
    );
    res.json(rows);
  } catch (err) { next(err); }
});
partnerRouter.post('/orders', createManualOrder);
partnerRouter.patch('/orders/:id/items', updateOrderItems);
partnerRouter.patch('/orders/:id/accept', (req, res, next) => { req.body.status = 'accepted_by_partner'; updateOrderStatus(req, res, next); });
partnerRouter.patch('/orders/:id/preparing', (req, res, next) => { req.body.status = 'preparing'; updateOrderStatus(req, res, next); });
partnerRouter.patch('/orders/:id/ready', (req, res, next) => { req.body.status = 'ready'; updateOrderStatus(req, res, next); });

const adminRouter = express.Router();
adminRouter.use(authenticate, requireRole('admin'));

adminRouter.get('/me', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT id, phone_number, full_name, is_super_admin, created_at FROM admins WHERE id = $1`, [req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Admin topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

adminRouter.post('/change-password', async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'current_password va new_password majburiy' });
    }
    if (String(new_password).length < 6) {
      return res.status(400).json({ error: 'Yangi parol kamida 6 belgidan iborat bo\'lishi kerak' });
    }

    const { rows } = await pool.query(`SELECT * FROM admins WHERE id = $1`, [req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Admin topilmadi' });
    const admin = rows[0];

    const matches = await bcrypt.compare(current_password, admin.password_hash);
    if (!matches) return res.status(400).json({ error: 'Joriy parol noto\'g\'ri' });

    const newHash = await bcrypt.hash(new_password, 10);
    await pool.query(`UPDATE admins SET password_hash = $1 WHERE id = $2`, [newHash, admin.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

adminRouter.get('/settings', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM platform_settings WHERE id = 1`);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.patch('/settings', async (req, res, next) => {
  try {
    const { auto_approve_couriers, auto_approve_partners } = req.body;
    const { rows } = await pool.query(
      `UPDATE platform_settings SET auto_approve_couriers=COALESCE($1,auto_approve_couriers),
         auto_approve_partners=COALESCE($2,auto_approve_partners), updated_at=NOW() WHERE id=1 RETURNING *`,
      [auto_approve_couriers, auto_approve_partners]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.get('/pending-count', async (req, res, next) => {
  try {
    const { rows: c } = await pool.query(`SELECT COUNT(*) FROM couriers WHERE verification_status = 'pending'`);
    const { rows: p } = await pool.query(`SELECT COUNT(*) FROM partners WHERE verification_status = 'pending'`);
    res.json({ couriers: Number(c[0].count), partners: Number(p[0].count) });
  } catch (err) { next(err); }
});
adminRouter.get('/users', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT id, phone_number, full_name, region, created_at FROM users ORDER BY created_at DESC LIMIT 200`);
    res.json(rows);
  } catch (err) { next(err); }
});
adminRouter.get('/couriers', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM couriers ORDER BY created_at DESC LIMIT 200`);
    res.json(rows);
  } catch (err) { next(err); }
});
adminRouter.patch('/couriers/:id/verify', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE couriers SET verification_status='approved', is_verified=TRUE, rejection_reason=NULL WHERE id=$1 RETURNING *`, [req.params.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.patch('/couriers/:id/reject', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE couriers SET verification_status='rejected', is_verified=FALSE, rejection_reason=$1 WHERE id=$2 RETURNING *`, [req.body.reason || 'Sabab ko\'rsatilmagan', req.params.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.patch('/couriers/:id/commission', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE couriers SET commission_rate = $1 WHERE id = $2 RETURNING *`, [req.body.commission_rate, req.params.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.get('/partners', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM partners ORDER BY created_at DESC LIMIT 200`);
    res.json(rows);
  } catch (err) { next(err); }
});
adminRouter.patch('/partners/:id/verify', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE partners SET verification_status='approved', is_active=TRUE, rejection_reason=NULL WHERE id=$1 RETURNING *`, [req.params.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.patch('/partners/:id/reject', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE partners SET verification_status='rejected', is_active=FALSE, rejection_reason=$1 WHERE id=$2 RETURNING *`, [req.body.reason || 'Sabab ko\'rsatilmagan', req.params.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.patch('/partners/:id/commission', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`UPDATE partners SET commission_rate = $1 WHERE id = $2 RETURNING *`, [req.body.commission_rate, req.params.id]);
    res.json(rows[0]);
  } catch (err) { next(err); }
});
adminRouter.get('/orders', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT o.id, o.total_amount, o.status, o.created_at, u.full_name AS user_name, p.business_name AS partner_name, c.full_name AS courier_name
      FROM orders o LEFT JOIN users u ON u.id=o.user_id LEFT JOIN partners p ON p.id=o.partner_id LEFT JOIN couriers c ON c.id=o.courier_id
      ORDER BY o.created_at DESC LIMIT 200`);
    res.json(rows);
  } catch (err) { next(err); }
});
adminRouter.get('/analytics/overview', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT COUNT(*) AS total_orders, COALESCE(SUM(total_amount) FILTER (WHERE status='delivered'),0) AS total_revenue,
             COUNT(*) FILTER (WHERE status='delivered') AS completed_orders, COUNT(*) FILTER (WHERE status='cancelled') AS cancelled_orders
      FROM orders`);
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ---- Tariflar (Dostavka/Taksi/Yuk/Eshikdan-eshikgacha) — admin to'liq boshqaradi ----
adminRouter.get('/tariffs', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM tariffs ORDER BY service_type, sort_order`);
    res.json(rows);
  } catch (err) { next(err); }
});

adminRouter.post('/tariffs', async (req, res, next) => {
  try {
    const { service_type, name, base_fare, price_per_km, price_per_minute, minimum_fare, sort_order } = req.body;
    if (!service_type || !name) return res.status(400).json({ error: 'service_type va name majburiy' });
    const { rows } = await pool.query(
      `INSERT INTO tariffs (service_type, name, base_fare, price_per_km, price_per_minute, minimum_fare, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [service_type, name, base_fare || 0, price_per_km || 0, price_per_minute || 0, minimum_fare || 0, sort_order || 0]
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

adminRouter.patch('/tariffs/:id', async (req, res, next) => {
  try {
    const { name, base_fare, price_per_km, price_per_minute, minimum_fare, is_active, sort_order } = req.body;
    const { rows } = await pool.query(
      `UPDATE tariffs SET
         name = COALESCE($1, name), base_fare = COALESCE($2, base_fare), price_per_km = COALESCE($3, price_per_km),
         price_per_minute = COALESCE($4, price_per_minute), minimum_fare = COALESCE($5, minimum_fare),
         is_active = COALESCE($6, is_active), sort_order = COALESCE($7, sort_order)
       WHERE id = $8 RETURNING *`,
      [name, base_fare, price_per_km, price_per_minute, minimum_fare, is_active, sort_order, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Tarif topilmadi' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

adminRouter.delete('/tariffs/:id', async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM tariffs WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) { next(err); }
});

// Barcha xizmat so'rovlari (Taksi/Yuk/Eshikdan-eshikgacha) — admin panel uchun
adminRouter.get('/service-requests', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT sr.*, u.full_name AS user_name, c.full_name AS courier_name
      FROM service_requests sr
      LEFT JOIN users u ON u.id = sr.user_id
      LEFT JOIN couriers c ON c.id = sr.courier_id
      ORDER BY sr.created_at DESC LIMIT 200`);
    res.json(rows);
  } catch (err) { next(err); }
});

// Barcha shaharlararo safarlar — admin panel uchun (nazorat/statistika)
adminRouter.get('/intercity-trips', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT t.*, c.full_name AS courier_name, c.phone_number AS courier_phone,
             (t.total_seats - t.available_seats) AS booked_seats
      FROM intercity_trips t
      LEFT JOIN couriers c ON c.id = t.courier_id
      ORDER BY t.departure_time DESC LIMIT 200`);
    res.json(rows);
  } catch (err) { next(err); }
});

// ================================================================
// 8. REAL-TIME (Socket.io)
// ================================================================
function initSockets(io) {
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Token kerak'));
    try {
      socket.user = jwt.verify(token, process.env.JWT_SECRET);
      next();
    } catch (err) {
      next(new Error('Token yaroqsiz'));
    }
  });

  io.on('connection', (socket) => {
    const { id, role } = socket.user;
    console.log(`[Socket] ulandi: role=${role} id=${id}`);
    if (role === 'partner') socket.join(`partner:${id}`);
    if (role === 'courier') socket.join(`courier:${id}`);
    socket.on('order:subscribe', (orderId) => socket.join(`order:${orderId}`));
    socket.on('request:subscribe', (requestId) => socket.join(`request:${requestId}`));
    socket.on('region:subscribe', (regionName) => socket.join(`region:${regionName}`));
    socket.on('disconnect', () => console.log(`[Socket] uzildi: role=${role} id=${id}`));
  });
}

// ================================================================
// 9. SERVER
// ================================================================
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
app.use((req, res, next) => { req.io = io; next(); });

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.use('/uploads', express.static(uploadDir));

app.use('/api/v1/auth', authRouter);
app.use('/api/v1/client', clientRouter);
app.use('/api/v1/courier', courierRouter);
app.use('/api/v1/partner', partnerRouter);
app.use('/api/v1/admin', adminRouter);

app.use(errorHandler);
initSockets(io);

// ================================================================
// ISHGA TUSHIRISHDAN OLDIN TEKSHIRUV (server ulanmasligi sabablarini
// darhol, tushunarli xato bilan ko'rsatish uchun)
// ================================================================
function checkRequiredEnv() {
  const required = ['DATABASE_URL', 'JWT_SECRET'];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    console.error('❌ Server ishga tushmadi: .env faylida quyidagi o\'zgaruvchilar yo\'q yoki bo\'sh:');
    missing.forEach((key) => console.error(`   - ${key}`));
    console.error('   .env.example faylidan nusxa oling (.env nomi bilan saqlang) va qiymatlarni to\'ldiring.');
    process.exit(1);
  }
  if (!process.env.GOOGLE_CLIENT_ID) {
    console.warn('⚠️  GOOGLE_CLIENT_ID .env da yo\'q — Google orqali kirish ishlamaydi (boshqa hammasi ishlayveradi).');
  }
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.warn('⚠️  TELEGRAM_BOT_TOKEN .env da yo\'q — Telegram orqali kirish ishlamaydi (boshqa hammasi ishlayveradi).');
  }
}

// Birinchi marta ishga tushganda admins jadvali bo'sh bo'lsa, .env dagi
// ADMIN_PHONE / ADMIN_PASSWORD asosida boshlang'ich admin hisobini yaratadi.
async function seedDefaultAdmin() {
  try {
    const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM admins');
    if (rows[0].count > 0) return;

    const phone = process.env.ADMIN_PHONE;
    const password = process.env.ADMIN_PASSWORD;
    if (!phone || !password) {
      console.warn('⚠️  admins jadvali bo\'sh, lekin .env da ADMIN_PHONE/ADMIN_PASSWORD yo\'q — admin panelga kirib bo\'lmaydi. .env ga qo\'shib, serverni qayta ishga tushiring.');
      return;
    }
    const password_hash = await bcrypt.hash(password, 10);
    await pool.query(
      `INSERT INTO admins (phone_number, full_name, password_hash) VALUES ($1, $2, $3)`,
      [phone, 'Bosh admin', password_hash]
    );
    console.log(`✅ Boshlang'ich admin yaratildi: ${phone} (parolni admin panelda kirgach albatta o'zgartiring)`);
  } catch (err) {
    console.error('Admin seed xatosi (admins jadvali mavjudligini tekshiring, schema.sql ni bazaga import qilganmisiz?):', err.message);
  }
}

checkRequiredEnv();

// ================================================================
// BIR MARTALIK SOZLASH: bazaga delivery_schema.sql'ni yuklash
// Terminal/PSQL ishlatib bo'lmaydigan holatlar uchun (masalan faqat telefondan
// boshqarilayotganda) — shu havolani brauzerda ochish orqali ham qilish mumkin:
//   https://SIZNING-DOMENINGIZ/api/v1/setup/migrate?secret=JWT_SECRET_QIYMATI
// Xavfsizlik uchun faqat JWT_SECRET to'g'ri kiritilsa ishlaydi.
// ================================================================
app.get('/api/v1/setup/migrate', async (req, res) => {
  if (!process.env.JWT_SECRET || req.query.secret !== process.env.JWT_SECRET) {
    return res.status(403).send('❌ Ruxsat yo\'q: ?secret=... to\'g\'ri JWT_SECRET qiymatini kiriting.');
  }
  try {
    const schemaPath = path.join(__dirname, 'delivery_schema.sql');
    if (!fs.existsSync(schemaPath)) {
      return res.status(500).send('❌ delivery_schema.sql fayli topilmadi. U server.js bilan bir papkada (repo ildizida) bo\'lishi kerak.');
    }
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await pool.query(sql);
    await seedDefaultAdmin();
    res.send('✅ Baza muvaffaqiyatli sozlandi! Barcha jadvallar yaratildi va boshlang\'ich admin (agar .env da ADMIN_PHONE/ADMIN_PASSWORD bo\'lsa) tayyor. Endi ilovalarni ishlatishingiz mumkin. Xavfsizlik uchun bu sahifani endi qayta ochmang.');
  } catch (err) {
    if (String(err.message).includes('already exists')) {
      return res.send('⚠️ Jadvallar allaqachon mavjud ekan (bu normal, agar oldin bir marta ishlatgan bo\'lsangiz). Xato tafsiloti: ' + err.message);
    }
    res.status(500).send('❌ Xato: ' + err.message);
  }
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, async () => {
  console.log(`Delivery backend ${PORT}-portda ishga tushdi`);
  try {
    await pool.query('SELECT 1');
    console.log('✅ PostgreSQL bazasiga ulanish muvaffaqiyatli');
  } catch (err) {
    console.error('❌ PostgreSQL bazasiga ulanib bo\'lmadi. DATABASE_URL to\'g\'riligini va bazaning ishga tushganini tekshiring:', err.message);
  }
  await seedDefaultAdmin();
});
