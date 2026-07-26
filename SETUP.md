# O'rnatish va sozlash qo'llanmasi

## 1. Nima o'zgardi

| Ilova | Eski nom | Yangi nom |
|---|---|---|
| Mijoz | Dostavka | **ProGo** |
| Kuryer/Taksi | Dostavka | **ProDriver** |
| Hamkor (restoran) | Dostavka | **ProHamkor** |
| Admin panel | Dostavka Admin | *(o'zgarmadi)* |

Qo'shimcha: admin panelga **kirish ekrani**, va 4 ta ilovaga **Google** hamda **Telegram** orqali kirish qo'shildi.

## 2. Nega server ulanmayotgan edi

Kodda muammo yo'q edi — sabab: loyihada `.env` fayli umuman yo'q edi, shuning uchun `DATABASE_URL` va `JWT_SECRET` bo'sh bo'lib, server yoki ishga tushmagan, yoki bazaga ulanolmagan. Endi server bu holatda **aniq xato yozib to'xtaydi** (avval jim o'lib qolardi), shuning uchun Render loglarida sababi darhol ko'rinadi.

Barcha 4 ta ilovada (`delivery_client_app.html`, `delivery_courier_app.html`, `delivery_partner_app.html`, `delivery_admin_panel.html`) `API_BASE` hozircha placeholder ko'rinishida:
```js
const API_BASE = 'https://SIZNING-SERVER-MANZILINGIZ.onrender.com/api/v1';
```
Serveringizni joylashtirgach, shu qatorni **har 4 ta faylda** haqiqiy manzilingizga almashtiring (masalan `https://mening-loyiham.onrender.com/api/v1`).

## 3. Bazani yangilash

`delivery_schema.sql` ga `admins` jadvali va OAuth ustunlari (`google_id`, `telegram_id`, `email`, `avatar_url`) qo'shildi.

- **Yangi baza** bo'lsa: yangilangan `delivery_schema.sql`ni to'liq import qiling.
- **Mavjud baza** bo'lsa (ma'lumotlarni yo'qotmaslik uchun), quyidagi buyruqlarni bajaring:

```sql
ALTER TABLE users    ADD COLUMN email VARCHAR(255), ADD COLUMN avatar_url TEXT, ADD COLUMN google_id VARCHAR(255) UNIQUE, ADD COLUMN telegram_id BIGINT UNIQUE;
ALTER TABLE couriers  ADD COLUMN email VARCHAR(255), ADD COLUMN avatar_url TEXT, ADD COLUMN google_id VARCHAR(255) UNIQUE, ADD COLUMN telegram_id BIGINT UNIQUE;
ALTER TABLE partners  ADD COLUMN email VARCHAR(255), ADD COLUMN avatar_url TEXT, ADD COLUMN google_id VARCHAR(255) UNIQUE, ADD COLUMN telegram_id BIGINT UNIQUE;
ALTER TABLE users    ALTER COLUMN phone_number DROP NOT NULL;
ALTER TABLE couriers  ALTER COLUMN phone_number DROP NOT NULL;
ALTER TABLE partners  ALTER COLUMN owner_phone  DROP NOT NULL;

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
```

## 4. `.env` faylini to'ldirish

`.env.example`ni nusxalab `.env` deb saqlang (yoki Render'da "Environment" bo'limiga qo'lda kiriting):

- `DATABASE_URL`, `JWT_SECRET` — **majburiy**, bo'lmasa server ishga tushmaydi.
- `ADMIN_PHONE`, `ADMIN_PASSWORD` — birinchi ishga tushishda shu login/parol bilan admin hisobi avtomatik yaratiladi. Admin panelda shu telefon+parol bilan kiring, keyin parolni albatta o'zgartiring (hozircha buni admin panel ichidan qilish funksiyasi yo'q — agar kerak bo'lsa, keyingi safar "admin parolini o'zgartirish" funksiyasini ham qo'shib beraman).
- `GOOGLE_CLIENT_ID`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` — ixtiyoriy. Bo'lmasa, backend "Google/Telegram sozlanmagan" degan aniq xato qaytaradi, boshqa hamma narsa normal ishlayveradi.

## 5. Google orqali kirishni sozlash

1. https://console.cloud.google.com/apis/credentials ga kiring, yangi loyiha yarating.
2. **Create Credentials → OAuth client ID → Web application**.
3. **Authorized JavaScript origins** ga ilovalaringiz joylashgan domenni qo'shing (masalan `https://progo-example.com`). Test uchun `http://localhost:PORT` ham qo'shish mumkin.
4. Olingan **Client ID**ni:
   - `.env` dagi `GOOGLE_CLIENT_ID` ga,
   - Har bir HTML faylning `<script>` qismidagi `const GOOGLE_CLIENT_ID = 'YOUR_GOOGLE_CLIENT_ID...'` qatoriga qo'ying (4 ta faylda: client, courier, partner — admin panelda Google/Telegram yo'q, chunki admin hisoblari ochiq ro'yxatdan o'tmaydi).

## 6. Telegram orqali kirishni sozlash

1. Telegram'da **@BotFather** ga yozing → `/newbot` → bot nomini tanlang.
2. `/setdomain` buyrug'i bilan botni ilovalaringiz joylashgan domenga bog'lang (Telegram Login Widget shart qiladi — domensiz ishlamaydi, shuning uchun `localhost`da test qilib bo'lmaydi, haqiqiy domenga joylab sinang).
3. BotFather bergan **tokenni** `.env` dagi `TELEGRAM_BOT_TOKEN` ga qo'ying.
4. Bot **username**ini (masalan `ProGoLoginBot`):
   - `.env` dagi `TELEGRAM_BOT_USERNAME` ga,
   - Har bir HTML fayldagi `const TELEGRAM_BOT_USERNAME = 'YOUR_BOT_USERNAME'` qatoriga qo'ying.

## 7. Ishga tushirish tartibi

```bash
npm install
# .env to'ldirilgan bo'lishi kerak
npm start
```

Konsolda quyidagilarni ko'rishingiz kerak:
```
Delivery backend 4000-portda ishga tushdi
✅ PostgreSQL bazasiga ulanish muvaffaqiyatli
✅ Boshlang'ich admin yaratildi: +998901234567 ...
```

Agar xato chiqsa — xabar aniq tushuntiradi (masalan qaysi `.env` o'zgaruvchi yo'q yoki bazaga nima uchun ulanmadi).

## 9. Yangi: Shaharlararo (intercity) tarif

20 km dan uzoq yo'nalishlar uchun — haydovchi oldindan safar e'lon qiladi (qayerdan, qayerga, qachon, nechta o'rindiq, narx), yo'lovchi esa qidirib o'rindiq band qiladi.

- **ProDriver** ilovasida yangi "Shaharlararo" tab paydo bo'ldi — faqat `car`/`moto` turidagi kuryerlar safar e'lon qila oladi.
- **ProGo** ilovasida bosh sahifada "🚌 Shaharlararo" kartasi qo'shildi — qidirish, band qilish, "Mening bandlovlarim".
- **Admin panel**da tarif qo'shish formasida "Shaharlararo" xizmat turi mavjud.

### Mavjud bazani yangilash

Agar bazangiz allaqachon ishlab turgan bo'lsa (ma'lumotlarni yo'qotmaslik uchun yangi `delivery_schema.sql`ni to'liq import qilmang), quyidagini bajaring:

```sql
ALTER TABLE tariffs DROP CONSTRAINT tariffs_service_type_check;
ALTER TABLE tariffs ADD CONSTRAINT tariffs_service_type_check
  CHECK (service_type IN ('delivery','taxi','cargo','door_to_door','intercity'));

CREATE TABLE intercity_trips (
    id                  BIGSERIAL PRIMARY KEY,
    courier_id          BIGINT NOT NULL REFERENCES couriers(id),
    from_region         VARCHAR(100) NOT NULL,
    from_district       VARCHAR(100),
    from_address_text   TEXT NOT NULL,
    from_lat            DOUBLE PRECISION,
    from_lng            DOUBLE PRECISION,
    to_region           VARCHAR(100) NOT NULL,
    to_district         VARCHAR(100),
    to_address_text     TEXT NOT NULL,
    to_lat              DOUBLE PRECISION,
    to_lng              DOUBLE PRECISION,
    distance_km         NUMERIC(10,2),
    departure_time      TIMESTAMPTZ NOT NULL,
    total_seats         SMALLINT NOT NULL CHECK (total_seats BETWEEN 1 AND 8),
    available_seats     SMALLINT NOT NULL CHECK (available_seats >= 0),
    price_per_seat      NUMERIC(12,2) NOT NULL CHECK (price_per_seat > 0),
    vehicle_type        VARCHAR(20),
    notes                TEXT,
    status               VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active','full','completed','cancelled')),
    created_at           TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE intercity_bookings (
    id                BIGSERIAL PRIMARY KEY,
    trip_id           BIGINT NOT NULL REFERENCES intercity_trips(id),
    user_id           BIGINT NOT NULL REFERENCES users(id),
    seats_booked      SMALLINT NOT NULL CHECK (seats_booked BETWEEN 1 AND 8),
    pickup_note       TEXT,
    total_price       NUMERIC(12,2) NOT NULL,
    status            VARCHAR(20) DEFAULT 'booked' CHECK (status IN ('booked','cancelled','completed')),
    created_at        TIMESTAMPTZ DEFAULT NOW(),
    cancelled_reason  TEXT
);

CREATE INDEX idx_intercity_trips_courier ON intercity_trips(courier_id);
CREATE INDEX idx_intercity_trips_status ON intercity_trips(status);
CREATE INDEX idx_intercity_trips_route ON intercity_trips(from_region, to_region, departure_time);
CREATE INDEX idx_intercity_bookings_trip ON intercity_bookings(trip_id);
CREATE INDEX idx_intercity_bookings_user ON intercity_bookings(user_id);

INSERT INTO tariffs (service_type, name, base_fare, price_per_km, price_per_minute, minimum_fare, sort_order) VALUES
  ('intercity', 'Shaharlararo (o''rindiq bo''yicha)', 0, 700, 0, 0, 1);
```

> Eslatma: `tariffs_service_type_check` — bu chegara (constraint) nomi Postgres tomonidan avtomatik berilgan bo'lishi mumkin. Agar yuqoridagi `DROP CONSTRAINT` xato bersa, avval haqiqiy nomini toping:
> ```sql
> SELECT conname FROM pg_constraint WHERE conrelid = 'tariffs'::regclass;
> ```
> va topilgan nomni `DROP CONSTRAINT` qatoriga qo'ying.


## 10. Hamkorlar uchun eslatma

Hamkor (restoran) OAuth orqali **yangi hisob ocholmaydi** — biznes nomi, litsenziya raqami kabi hujjatlar majburiy bo'lgani uchun. Google/Telegram hamkorlar uchun faqat oldin oddiy ro'yxatdan o'tgan hisoblarga **tezkor kirish** vositasi. Kuryerlar esa OAuth orqali yangi hisob ochishi mumkin, lekin kirgach hujjatlarni to'ldirish ekrani chiqadi (mavjud "profil to'ldirish" oqimi orqali).

## 11. Keyingi qadam: server manzilini joylash

Render (yoki boshqa xizmat)da ro'yxatdan o'tib, backendni joylashtirgandan so'ng, menga **yangi server havolangizni** yuboring — men uni barcha 4 ta ilovadagi `API_BASE` qatoriga o'zim joylab, tayyor fayllarni qaytadan taqdim etaman. Sizga qo'lda hech narsa o'zgartirish shart emas.

## 12. Play Market'ga chiqarish (kelajakdagi bosqich)

Hozirgi ilovalar — HTML/JS bilan yozilgan **veb-ilovalar**. Play Market'ga APK sifatida chiqarish uchun ularni "mahalliy ilova qobig'i"ga o'rash kerak bo'ladi (masalan, Capacitor yoki TWA — Trusted Web Activity orqali). Bu alohida bosqich va quyidagilar talab qilinadi:
- Server manzili **doimiy va barqaror** ishlashi (backend joylashtirilgan, `.env` to'liq sozlangan)
- Google Play Console'da dasturchi hisobi ($25 bir martalik to'lov)
- Ilova ikonkasi, skrinshotlari, tavsifi va maxfiylik siyosati (privacy policy)

Server ishga tushib, barqaror ishlayotganini tasdiqlagach, shu bosqichga birga o'tamiz.
