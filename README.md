# منصة أبو راضي 🎓

منصة تعليمية لطلاب المرحلة الثانوية — محاضرات فيديو مرفوعة مباشرة على [Gumlet](https://gumlet.com)، بواجهة عربية (RTL) وثيم أحمر.

## بنية المشروع

| الملف | الوصف |
|---|---|
| `index.html` | واجهة الطالب (الرئيسية، البحث، الدخول/التسجيل) |
| `admin.html` | لوحة تحكم الإدارة — رفع المحاضرات وإدارة الطلاب |
| `api/gumlet.js` | دالة Vercel: إنشاء تذاكر رفع Gumlet (التوكن server-side فقط) |
| `database.rules.json` | قواعد أمان Firebase Realtime Database |
| `manifest.json` | إعدادات PWA |
| `tests/` + `scripts/test-all.sh` | اختبارات قواعد Firebase + اختبارات واجهة Playwright |

## الرفع على Gumlet (Direct Upload)

- الملف بيروح **مباشر من المتصفح إلى Gumlet** (حتى 300MB) — السيرفر بيعمل تذكرة الرفع فقط والتوكن مش بيظهر للمتصفح أبدًا.
- متغيرات البيئة المطلوبة على Vercel:
  - `GUMLET_PAT` — Personal Access Token من Gumlet Dashboard (sensitive).
  - `GUMLET_WORKSPACE_ID` — معرّف الـ Workspace (لو Gumlet رفض الطلب بدونه).

## الاختبارات

```bash
npm test        # قواعد Firebase (emulators) + اختبارات الواجهة (Playwright)
```

## التشغيل محليًا

```bash
python3 -m http.server 8080   # ثم افتح http://localhost:8080/index.html
```
