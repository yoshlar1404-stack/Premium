-- ============================================================
-- "DELIVERY" LOYIHASI — PostgreSQL Ma'lumotlar Bazasi Sxemasi
-- ============================================================

-- ============ 0. AUTENTIFIKATSIYA ============
-- Telefon raqam = login, parol = doimiy parol (SMS kod yoki Telegram bot shart emas).
-- Har bir rol jadvalida (users/couriers/partners) o'z password_hash ustuni bor.

-- ============ 0.1 PLATFORMA SOZLAMALARI ============
-- Yagona qator: admin panelidagi "Avtomatik tasdiqlash" tugmalari shu yerga yoziladi.
-- TRUE bo'lsa — kuryer/hamkor ro'yxatdan o'tishi bilanoq (tekshiruvsiz) tasdiqlangan hisoblanadi.
-- FALSE bo'lsa — admin panelda qo'lda ko'rib chiqib tasdiqlash/rad etish kerak.
CREATE TABLE platform_settings (
    id                       SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),  -- faqat bitta qator bo'lishini ta'minlaydi
    auto_approve_couriers    BOOLEAN DEFAULT FALSE,
    auto_approve_partners    BOOLEAN DEFAULT FALSE,
    updated_at               TIMESTAMPTZ DEFAULT NOW()
);
INSERT INTO platform_settings (id) VALUES (1);

-- ============ 0.2 ADMINLAR ============
-- Admin panelga kirish uchun. Telefon raqam + parol bilan kiriladi.
-- Boshlang'ich admin hisobi bu yerda YOZILMAYDI — server.js birinchi marta ishga
-- tushganda .env faylidagi ADMIN_PHONE va ADMIN_PASSWORD asosida xavfsiz (bcrypt
-- bilan xeshlab) o'zi yaratadi. Shuning uchun .env ni to'g'ri to'ldirish shart.
CREATE TABLE admins (
    id              BIGSERIAL PRIMARY KEY,
    phone_number    VARCHAR(20) UNIQUE NOT NULL,
    full_name       VARCHAR(255),
    password_hash   TEXT NOT NULL,
    failed_login_attempts SMALLINT DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    is_super_admin  BOOLEAN DEFAULT TRUE,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 1. FOYDALANUVCHILAR (Mijozlar) ============
CREATE TABLE users (
    id              BIGSERIAL PRIMARY KEY,
    phone_number    VARCHAR(20) UNIQUE,            -- Google/Telegram orqali ro'yxatdan o'tganda vaqtincha NULL bo'lishi mumkin
    full_name       VARCHAR(255),
    password_hash   TEXT,
    failed_login_attempts SMALLINT DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    region          VARCHAR(100),
    district        VARCHAR(100),
    is_verified     BOOLEAN DEFAULT FALSE,
    -- ---- Ijtimoiy tarmoqlar orqali kirish ----
    email           VARCHAR(255),
    avatar_url      TEXT,
    google_id       VARCHAR(255) UNIQUE,
    telegram_id     BIGINT UNIQUE,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE user_addresses (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT REFERENCES users(id) ON DELETE CASCADE,
    title           VARCHAR(100),          -- "Uy", "Ish" va h.k.
    address_text    TEXT NOT NULL,
    latitude        DOUBLE PRECISION,      -- GPS aniqlanmasa NULL (faqat matn manzil bilan ham saqlanishi mumkin)
    longitude       DOUBLE PRECISION,
    is_default      BOOLEAN DEFAULT FALSE,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 2. KURYERLAR ============
CREATE TABLE couriers (
    id              BIGSERIAL PRIMARY KEY,
    phone_number    VARCHAR(20) UNIQUE,            -- Google/Telegram orqali ro'yxatdan o'tganda vaqtincha NULL bo'lishi mumkin
    full_name       VARCHAR(255),
    password_hash   TEXT,
    failed_login_attempts SMALLINT DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    vehicle_type    VARCHAR(20) CHECK (vehicle_type IN ('foot','bicycle','moto','car')),
    region          VARCHAR(100),
    district        VARCHAR(100),
    is_online       BOOLEAN DEFAULT FALSE,
    -- ---- Ijtimoiy tarmoqlar orqali kirish ----
    email           VARCHAR(255),
    avatar_url      TEXT,
    google_id       VARCHAR(255) UNIQUE,
    telegram_id     BIGINT UNIQUE,

    -- Qaysi xizmatlarni bajarishga tayyorligi (Yandex kabi — bir kuryer bir nechta xizmatni bajara oladi)
    offers_delivery      BOOLEAN DEFAULT TRUE,   -- Dostavka (taom/mahsulot)
    offers_taxi          BOOLEAN DEFAULT FALSE,  -- Taksi (yo'lovchi)
    offers_cargo         BOOLEAN DEFAULT FALSE,  -- Yuk yetkazish
    offers_door_to_door  BOOLEAN DEFAULT FALSE,  -- Eshikdan eshikgacha (shaxsiy buyum/hujjat va h.k.)

    -- Hujjatlar (ro'yxatdan o'tishda to'ldiriladi)
    birth_date              DATE,
    id_document_number      VARCHAR(50),   -- pasport / ID karta raqami
    id_document_photo_url   TEXT,
    selfie_photo_url        TEXT,
    driver_license_number   VARCHAR(50),   -- faqat moto/avto uchun
    driver_license_photo_url TEXT,
    vehicle_plate_number    VARCHAR(20),   -- faqat moto/avto uchun
    vehicle_photo_url       TEXT,

    -- Tasdiqlash holati
    verification_status     VARCHAR(20) DEFAULT 'pending'
                             CHECK (verification_status IN ('pending','approved','rejected')),
    rejection_reason         TEXT,
    is_verified     BOOLEAN DEFAULT FALSE,   -- verification_status='approved' bilan sinxron

    rating          NUMERIC(2,1) DEFAULT 5.0,
    balance         NUMERIC(12,2) DEFAULT 0,
    commission_rate NUMERIC(4,2) DEFAULT 10.00,   -- admin har bir kuryer uchun alohida belgilaydi (masalan 0%, 5%, 10%)
    current_lat     DOUBLE PRECISION,
    current_lng     DOUBLE PRECISION,
    location_updated_at TIMESTAMPTZ,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 3. RESTORAN / DO'KON (Hamkorlar) ============
CREATE TABLE partners (
    id              BIGSERIAL PRIMARY KEY,
    owner_phone     VARCHAR(20) UNIQUE,            -- Google/Telegram orqali ro'yxatdan o'tganda vaqtincha NULL bo'lishi mumkin
    password_hash   TEXT,
    failed_login_attempts SMALLINT DEFAULT 0,
    locked_until    TIMESTAMPTZ,
    -- ---- Ijtimoiy tarmoqlar orqali kirish ----
    email           VARCHAR(255),
    avatar_url      TEXT,
    google_id       VARCHAR(255) UNIQUE,
    telegram_id     BIGINT UNIQUE,
    business_name   VARCHAR(255) NOT NULL,
    business_type   VARCHAR(20) CHECK (business_type IN ('restaurant','shop','pharmacy','sklad','other')),
    region          VARCHAR(100),
    district        VARCHAR(100),
    address_text    TEXT,
    latitude        DOUBLE PRECISION,
    longitude       DOUBLE PRECISION,
    logo_url        TEXT,

    -- Hujjatlar (ro'yxatdan o'tishda to'ldiriladi)
    owner_full_name             VARCHAR(255),
    owner_passport_number       VARCHAR(50),
    owner_passport_photo_url    TEXT,
    business_license_number     VARCHAR(50),   -- STIR yoki faoliyat litsenziyasi raqami
    business_license_photo_url  TEXT,
    storefront_photo_url        TEXT,          -- do'kon/restoran tashqi ko'rinishi (ixtiyoriy)

    -- Tasdiqlash holati
    verification_status         VARCHAR(20) DEFAULT 'pending'
                                 CHECK (verification_status IN ('pending','approved','rejected')),
    rejection_reason             TEXT,
    is_active       BOOLEAN DEFAULT FALSE,        -- verification_status='approved' bilan sinxron
    is_open         BOOLEAN DEFAULT FALSE,        -- hozir ishlayaptimi (smena holati)
    commission_rate NUMERIC(4,2) DEFAULT 10.00,   -- admin har bir hamkor uchun alohida belgilaydi
    balance         NUMERIC(12,2) DEFAULT 0,       -- platformaga to'lanishi kerak bo'lgan xizmat haqi (naqd to'lovlar uchun)
    rating          NUMERIC(2,1) DEFAULT 5.0,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE menu_categories (
    id              BIGSERIAL PRIMARY KEY,
    partner_id      BIGINT REFERENCES partners(id) ON DELETE CASCADE,
    name            VARCHAR(100) NOT NULL,
    sort_order      INT DEFAULT 0
);

CREATE TABLE menu_items (
    id              BIGSERIAL PRIMARY KEY,
    partner_id      BIGINT REFERENCES partners(id) ON DELETE CASCADE,
    category_id     BIGINT REFERENCES menu_categories(id) ON DELETE SET NULL,
    name            VARCHAR(255) NOT NULL,
    description     TEXT,
    price           NUMERIC(10,2) NOT NULL,
    image_url       TEXT,
    is_available    BOOLEAN DEFAULT TRUE,
    prep_time_min   INT DEFAULT 15,             -- tayyorlash vaqti
    stock_quantity  INT,                        -- ombordagi miqdori (NULL = cheklanmagan, masalan restoran taomlari uchun)
    size_label      VARCHAR(50),                -- hajmi/o'lchami (masalan "0.5L", "300g", "L razmer")
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 4. BUYURTMALAR ============
CREATE TABLE orders (
    id                  BIGSERIAL PRIMARY KEY,
    user_id             BIGINT REFERENCES users(id),   -- ilova orqali kelgan buyurtmada to'ldiriladi
    partner_id          BIGINT REFERENCES partners(id),
    courier_id          BIGINT REFERENCES couriers(id),
    delivery_address_id BIGINT REFERENCES user_addresses(id),
    customer_name       VARCHAR(255),   -- hamkor qo'lda kiritgan buyurtmalar uchun (telefon orqali kelgan mijoz)
    customer_phone      VARCHAR(20),
    manual_address_text TEXT,           -- user_addresses'siz, qo'lda kiritilgan manzil
    source              VARCHAR(20) DEFAULT 'app' CHECK (source IN ('app','partner_manual')),
    status              VARCHAR(30) DEFAULT 'created'
                         CHECK (status IN (
                            'created','accepted_by_partner','preparing','ready',
                            'courier_assigned','picked_up','on_the_way',
                            'delivered','cancelled'
                         )),
    subtotal            NUMERIC(12,2) NOT NULL,
    delivery_fee        NUMERIC(12,2) DEFAULT 0,
    total_amount        NUMERIC(12,2) NOT NULL,
    payment_method      VARCHAR(20) DEFAULT 'cash' CHECK (payment_method IN ('cash','cash_on_delivery')),
    payment_status      VARCHAR(20) DEFAULT 'pending' CHECK (payment_status IN ('pending','paid')),
    -- ---- "Sklad" (Naложенный платёж / COD) uchun: mijoz pulni oldindan to'lamaydi,
    -- kuryer yetkazganda naqd oladi, keyin tovar narxini (subtotal) sotuvchiga topshiradi.
    cod_amount_due_to_partner  NUMERIC(12,2) DEFAULT 0,  -- kuryer sotuvchiga topshirishi kerak bo'lgan summa (odatda = subtotal)
    cod_settled                BOOLEAN DEFAULT FALSE,     -- sotuvchi pulni qabul qilib olganini tasdiqladimi
    cod_settled_at              TIMESTAMPTZ,
    courier_commission  NUMERIC(12,2),
    partner_commission  NUMERIC(12,2),
    offered_courier_ids BIGINT[] DEFAULT '{}',   -- rad etgan/javob bermagan kuryerlar (qayta taklif qilinmasligi uchun)
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    accepted_at         TIMESTAMPTZ,
    ready_at            TIMESTAMPTZ,
    picked_up_at        TIMESTAMPTZ,
    delivered_at        TIMESTAMPTZ,
    cancelled_reason    TEXT
);

CREATE TABLE order_items (
    id              BIGSERIAL PRIMARY KEY,
    order_id        BIGINT REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id    BIGINT REFERENCES menu_items(id),
    item_name       VARCHAR(255) NOT NULL,   -- narx/nom o'zgarsa ham tarix saqlanadi
    unit_price      NUMERIC(10,2) NOT NULL,
    quantity        INT NOT NULL DEFAULT 1,
    note            TEXT
);

-- ============ 5. REAL-TIME KURYER TRACKING (tarix) ============
CREATE TABLE courier_location_history (
    id              BIGSERIAL PRIMARY KEY,
    courier_id      BIGINT REFERENCES couriers(id) ON DELETE CASCADE,
    order_id        BIGINT REFERENCES orders(id) ON DELETE CASCADE,
    latitude        DOUBLE PRECISION NOT NULL,
    longitude       DOUBLE PRECISION NOT NULL,
    recorded_at     TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 6. SHARHLAR / REYTINGLAR ============
CREATE TABLE reviews (
    id              BIGSERIAL PRIMARY KEY,
    order_id        BIGINT REFERENCES orders(id) ON DELETE CASCADE,
    user_id         BIGINT REFERENCES users(id),
    partner_rating  SMALLINT CHECK (partner_rating BETWEEN 1 AND 5),
    courier_rating  SMALLINT CHECK (courier_rating BETWEEN 1 AND 5),
    comment         TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 7. TO'LOV ============
-- Hozircha faqat naqd pul bilan to'lanadi (kuryer buyurtmani topshirishda naqd oladi).
-- Onlayn to'lov (Click/Payme) kerak bo'lganda shu yerga alohida jadval qo'shiladi.

-- ============ 8. TARIFLAR (admin sozlaydi — Yandex kabi) ============
-- Har bir xizmat turi uchun bir nechta tarif bo'lishi mumkin (masalan Taksi: Standart/Comfort).
CREATE TABLE tariffs (
    id              BIGSERIAL PRIMARY KEY,
    service_type    VARCHAR(20) NOT NULL CHECK (service_type IN ('delivery','taxi','cargo','door_to_door','intercity','sklad')),
    name            VARCHAR(100) NOT NULL,        -- masalan "Ekonom", "Komfort", "Katta yuk mashinasi"
    base_fare       NUMERIC(10,2) DEFAULT 0,       -- boshlang'ich narx (qadam bosilganda)
    price_per_km    NUMERIC(10,2) DEFAULT 0,       -- har km uchun narx
    price_per_minute NUMERIC(10,2) DEFAULT 0,      -- har daqiqa uchun narx (kutish/tirbandlik uchun)
    minimum_fare    NUMERIC(10,2) DEFAULT 0,       -- eng kam to'lov
    min_courier_rating NUMERIC(2,1) DEFAULT 0,     -- shu tarif uchun kuryerning eng kam reytingi (masalan Biznes uchun 4.7+)
    is_active       BOOLEAN DEFAULT TRUE,
    sort_order      INT DEFAULT 0,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ============ 9. XIZMAT SO'ROVLARI (Taksi / Yuk / Eshikdan eshikgacha) ============
-- "orders" jadvali faqat restoran/do'kon orqali keladigan Dostavka buyurtmalari uchun.
-- Bu jadval esa restoransiz, to'g'ridan-to'g'ri "olib ketish nuqtasi -> tashlash nuqtasi"
-- shaklidagi xizmatlar (Taksi, Yuk, Eshikdan eshikgacha) uchun ishlatiladi.
CREATE TABLE service_requests (
    id                  BIGSERIAL PRIMARY KEY,
    service_type        VARCHAR(20) NOT NULL CHECK (service_type IN ('taxi','cargo','door_to_door')),
    user_id             BIGINT REFERENCES users(id),
    courier_id          BIGINT REFERENCES couriers(id),
    tariff_id           BIGINT REFERENCES tariffs(id),

    pickup_address      TEXT NOT NULL,
    pickup_lat          DOUBLE PRECISION,
    pickup_lng          DOUBLE PRECISION,
    dropoff_address     TEXT NOT NULL,
    dropoff_lat         DOUBLE PRECISION,
    dropoff_lng         DOUBLE PRECISION,
    distance_km         NUMERIC(10,2),

    estimated_price     NUMERIC(12,2),
    final_price         NUMERIC(12,2),
    payment_method      VARCHAR(20) DEFAULT 'cash' CHECK (payment_method IN ('cash')),
    courier_commission  NUMERIC(12,2),

    notes               TEXT,   -- masalan yukning tavsifi, yoki eshikdan-eshikgacha uchun qo'shimcha izoh
    status              VARCHAR(30) DEFAULT 'searching'
                         CHECK (status IN ('searching','courier_assigned','picked_up','on_the_way','delivered','cancelled')),
    offered_courier_ids BIGINT[] DEFAULT '{}',

    created_at          TIMESTAMPTZ DEFAULT NOW(),
    accepted_at         TIMESTAMPTZ,
    picked_up_at        TIMESTAMPTZ,
    delivered_at        TIMESTAMPTZ,
    cancelled_reason    TEXT
);

CREATE INDEX idx_service_requests_user ON service_requests(user_id);
CREATE INDEX idx_service_requests_courier ON service_requests(courier_id);
CREATE INDEX idx_service_requests_status ON service_requests(status);

-- ============ 9.1 SHAHARLARARO SAFARLAR (20 km dan uzoq yo'nalishlar) ============
-- Bu "service_requests"dan farqli — bu yerda YAQIN kuryer avtomatik qidirilmaydi.
-- Haydovchi OLDINDAN safar E'LON QILADI (qayerdan, qayerga, qachon, nechta o'rindiq,
-- o'rindiq narxi), yo'lovchilar esa shu e'lonlarni qidirib, kerakli sondagi
-- o'rindiqni OLDINDAN band qiladi (BlaBlaCar/Yandex shaharlararo tipidagi oqim).
CREATE TABLE intercity_trips (
    id                  BIGSERIAL PRIMARY KEY,
    courier_id          BIGINT NOT NULL REFERENCES couriers(id),

    from_region         VARCHAR(100) NOT NULL,
    from_district       VARCHAR(100),
    from_address_text   TEXT NOT NULL,     -- masalan "Toshkent, Qo'yliq bozori oldi"
    from_lat            DOUBLE PRECISION,
    from_lng            DOUBLE PRECISION,

    to_region           VARCHAR(100) NOT NULL,
    to_district         VARCHAR(100),
    to_address_text     TEXT NOT NULL,     -- masalan "Samarqand, Registon maydoni yaqinida"
    to_lat              DOUBLE PRECISION,
    to_lng              DOUBLE PRECISION,

    distance_km         NUMERIC(10,2),     -- taxminiy masofa (frontendda hisoblanib yuboriladi)
    departure_time       TIMESTAMPTZ NOT NULL,   -- jo'nash sanasi va vaqti

    total_seats          SMALLINT NOT NULL CHECK (total_seats BETWEEN 1 AND 8),
    available_seats       SMALLINT NOT NULL CHECK (available_seats >= 0),
    price_per_seat         NUMERIC(12,2) NOT NULL CHECK (price_per_seat > 0),

    vehicle_type            VARCHAR(20),    -- odatda couriers.vehicle_type'dan olinadi ('car')
    notes                    TEXT,           -- masalan "faqat naqd", "yukxaltasi bor", qo'shimcha shartlar

    status                   VARCHAR(20) DEFAULT 'active'
                              CHECK (status IN ('active','full','completed','cancelled')),
    created_at               TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE intercity_bookings (
    id                BIGSERIAL PRIMARY KEY,
    trip_id           BIGINT NOT NULL REFERENCES intercity_trips(id),
    user_id           BIGINT NOT NULL REFERENCES users(id),

    seats_booked      SMALLINT NOT NULL CHECK (seats_booked BETWEEN 1 AND 8),
    pickup_note       TEXT,               -- yo'lovchining aniq olib ketish manzili/vaqti bo'yicha izohi
    total_price       NUMERIC(12,2) NOT NULL,

    status            VARCHAR(20) DEFAULT 'booked'
                       CHECK (status IN ('booked','cancelled','completed')),
    created_at        TIMESTAMPTZ DEFAULT NOW(),
    cancelled_reason  TEXT
);

CREATE INDEX idx_intercity_trips_courier ON intercity_trips(courier_id);
CREATE INDEX idx_intercity_trips_status ON intercity_trips(status);
CREATE INDEX idx_intercity_trips_route ON intercity_trips(from_region, to_region, departure_time);
CREATE INDEX idx_intercity_bookings_trip ON intercity_bookings(trip_id);
CREATE INDEX idx_intercity_bookings_user ON intercity_bookings(user_id);

-- ============ INDEXLAR (tezlik uchun) ============
CREATE INDEX idx_orders_user ON orders(user_id);
CREATE INDEX idx_orders_partner ON orders(partner_id);
CREATE INDEX idx_orders_courier ON orders(courier_id);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_menu_items_partner ON menu_items(partner_id);
CREATE INDEX idx_couriers_online_region ON couriers(is_online, region, district);
CREATE INDEX idx_courier_location_history_order ON courier_location_history(order_id);

-- ============ BOSHLANG'ICH TARIFLAR (namuna — admin panelda o'zgartirish/qo'shish mumkin) ============
INSERT INTO tariffs (service_type, name, base_fare, price_per_km, price_per_minute, minimum_fare, min_courier_rating, sort_order) VALUES
  ('delivery', 'Standart yetkazish', 8000, 1500, 0, 12000, 0, 1),
  ('taxi', 'Ekonom', 5000, 1700, 150, 9000, 0, 1),
  ('taxi', 'Komfort', 7000, 2200, 200, 13000, 4.3, 2),
  ('taxi', 'Komfort+', 9000, 2800, 250, 17000, 4.6, 3),
  ('taxi', 'Biznes', 14000, 3800, 350, 25000, 4.8, 4),
  ('cargo', 'Kichik yuk (gazel)', 20000, 3000, 0, 30000, 0, 1),
  ('door_to_door', 'Hujjat/buyum yetkazish', 10000, 2000, 0, 15000, 0, 1),
  ('intercity', 'Shaharlararo (o''rindiq bo''yicha)', 0, 700, 0, 0, 0, 1);
INSERT INTO tariffs (service_type, name, base_fare, price_per_km, price_per_minute, minimum_fare, sort_order) VALUES
  ('sklad', 'Sklad (naqd pulda yetkazish)', 6000, 1500, 0, 10000, 1);
-- Eslatma: 'intercity' uchun price_per_km — haydovchiga o'rindiq narxini taklif qilishda
-- ko'rsatiladigan TAXMINIY qiymat (masalan 700 so'm/km x masofa / o'rtacha 3 yo'lovchi).
-- Yakuniy narxni haydovchi safar e'lon qilganda o'zi belgilaydi.
