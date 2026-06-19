# نظام فينلاند — نسخة الويب (Railway)

نسخة ويب تعليمية من نظام فينلاند لتقييم السلوك التكيفي. خادم Node/Express + قاعدة بيانات SQLite مشفّرة محفوظة على Railway Volume، مع حسابات متعددة المستخدمين (تسجيل دخول/إنشاء حساب). يعيد استخدام نفس نماذج المقاييس ومنطق الحساب من نسخة سطح المكتب.

> ⚠️ منصة تعليمية لأغراض التدريب — لا تُستخدم لبيانات مرضى حقيقية.

---

## التشغيل محلياً (تجربة قبل النشر)

```bash
cd VinelandWeb
npm install
# عيّن المتغيرات (Linux/Mac):
export DB_KEY="any-long-random-string"
export JWT_SECRET="another-long-random-string"
export DATA_DIR="./data"
npm start
```
ثم افتح: http://localhost:3000 وأنشئ حساباً.

على Windows (PowerShell):
```powershell
$env:DB_KEY="any-long-random-string"; $env:JWT_SECRET="another-random"; $env:DATA_DIR=".\data"; npm start
```

---

## النشر على Railway

### 1) ارفع المجلد إلى GitHub
```bash
cd VinelandWeb
git init
git add .
git commit -m "Vineland web edition"
git branch -M main
git remote add origin https://github.com/<username>/<repo>.git
git push -u origin main
```

### 2) أنشئ مشروعاً على Railway
- ادخل https://railway.app → **New Project** → **Deploy from GitHub repo** → اختر المستودع.
- سيكتشف Railway تطبيق Node تلقائياً ويشغّل `npm install` ثم `npm start`.

### 3) أضف Volume (مهم — لحفظ البيانات)
- في صفحة الخدمة: **Variables/Settings → Volumes → New Volume**.
- اضبط **Mount path** على: `/data`
- بدون Volume ستُمحى البيانات عند كل إعادة نشر.

### 4) اضبط متغيّرات البيئة (Variables)
| المتغيّر | القيمة |
|---|---|
| `DB_KEY` | نص عشوائي طويل (مفتاح تشفير قاعدة البيانات) — مثال: ناتج `openssl rand -hex 32` |
| `JWT_SECRET` | نص عشوائي طويل (لجلسات الدخول) |
| `DATA_DIR` | `/data` (نفس مسار الـ Volume) |
| `NODE_ENV` | `production` |

> ملاحظة: لا تُغيّر `DB_KEY` بعد إنشاء بيانات، وإلا تعذّر فك تشفير القاعدة. احتفظ به في مكان آمن.

### 5) فعّل الدومين العام
- **Settings → Networking → Generate Domain** للحصول على رابط مثل `https://your-app.up.railway.app`.

### 6) الاستخدام
- افتح الرابط → **إنشاء حساب جديد** → ابدأ بإضافة المراجعين وتطبيق المقاييس.
- كل حساب يرى بياناته فقط (معزولة عن بقية الحسابات).

---

## كيف تعمل

- **الخادم** (`server.js`): Express + مصادقة JWT في كوكي آمن، وREST API للمراجعين/الجلسات/النتائج/التقارير/الإحصاءات.
- **قاعدة البيانات** (`webdb.js`): SQLite عبر sql.js (WASM) مخزّنة كملف مشفّر AES‑256‑GCM داخل `DATA_DIR`. المفتاح مشتق من `DB_KEY`.
- **الواجهة** (`public/`): نفس واجهة نسخة سطح المكتب، لكنها تتصل بالخادم عبر fetch؛ تتضمن نماذج المقاييس السبعة كما هي.
- **الأمان**: كلمات المرور مُجزّأة بـ bcrypt، الجلسات عبر JWT، والبيانات معزولة لكل مستخدم (`user_id`).

## الملفات
```
VinelandWeb/
├─ server.js          خادم Express + REST API + مصادقة
├─ webdb.js           طبقة البيانات (SQLite مشفّرة + حسابات)
├─ package.json
├─ railway.json       إعداد النشر
├─ .env.example       نموذج متغيّرات البيئة
└─ public/
   ├─ index.html      دخول/إنشاء حساب + الواجهة
   ├─ app.js          منطق الواجهة (fetch)
   ├─ styles.css
   ├─ lib/chart.umd.min.js
   └─ assessments/    نماذج المقاييس السبعة
```
