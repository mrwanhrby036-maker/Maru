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
  - `GUMLET_PAT` — Personal Access Token من Gumlet Dashboard (بصلاحية **Video Admin**، ومحفوظ كـ sensitive).
- متغيرات اختيارية (بتتحدد تلقائيًا من التوكن لو مش موجودة):
  - `GUMLET_WORKSPACE_ID` — معرّف الـ Workspace، بيتجاب من Gumlet Dashboard بزر **Copy workspace ID** جنب اسم الـ Workspace.
  - `GUMLET_WORKSPACE_NAME` — اسم الـ Workspace، للاختيار بين أكثر من Workspace من غير ما تكتب الـ ID.
- دالة `/api/gumlet` بتحدد الـ Workspace بالترتيب: من الطلب ← `GUMLET_WORKSPACE_ID` ← البحث تلقائيًا في `/video/workspaces` بالتوكن. لو الحساب فيه أكثر من Workspace ومفيش تحديد، بترجع رسالة 409 فيها أسماء الـ Workspaces المتاحة لحد ما تحدد واحد.
- للتشخيص: زر **اختبار الاتصال بـ Gumlet** في لوحة التحكم بيبعت `{ "action": "workspace" }` وبيتحقق من التوكن والـ Workspace من غير رفع أي ملف.
- ملاحظة: Gumlet بيرفض تذكرة الرفع بـ `400 workspace_id is a required parameters.` لو الـ Workspace مش متحدد — وده كان سبب فشل الرفع قبل الإصلاح.

## الاختبارات

```bash
npm test        # قواعد Firebase (emulators) + اختبارات الواجهة (Playwright)
```

## التشغيل محليًا

```bash
python3 -m http.server 8080   # ثم افتح http://localhost:8080/index.html
```
