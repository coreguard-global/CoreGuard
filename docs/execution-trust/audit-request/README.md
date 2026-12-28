# حزمة طلب التدقيق الأمني الخارجي المستقل لـ PR #308

هذه حزمة جاهزة لإرسالها إلى جهة تدقيق أمني مستقلة. لا تعني هذه الحزمة أن التدقيق بدأ أو تم أو نجح.

## الملفات

- [PR308-EXTERNAL-SECURITY-AUDIT-REQUEST.md](PR308-EXTERNAL-SECURITY-AUDIT-REQUEST.md) — الطلب الكامل: النطاق، الملفات، الأسئلة، طريقة إعادة إنتاج النتائج، المخرجات المطلوبة، وما لا يجوز ادعاؤه قبل التدقيق.
- [PR308-SCOPE-MANIFEST.json](PR308-SCOPE-MANIFEST.json) — بيان آلي دقيق لكل ملفات PR #308 عند commit التدقيق (122 ملفًا) والـ commits والإحصاءات والادعاءات الممنوعة.
- [PR308-COVER-EMAIL.md](PR308-COVER-EMAIL.md) — نص رسالة قصيرة جاهزة لإرسالها مع الطلب.

## الـ commit المثبت

- PR: https://github.com/coreguard-global/CoreGuard/pull/308
- Base SHA: `2b9be8f57dd8ab7209dca8c69728d692ecc1d9ae`
- Audit pin SHA (code under review): `78569709818106c104dd155373c6bbd10175881f`
- الملفات المتغيرة عند commit التدقيق: 122 ملفًا (8497 إضافة، 375 حذفًا)
- الحزمة محفوظة داخل المستودع في `docs/execution-trust/audit-request/` وأُضيفت في commit توثيقي لاحق لـ PR #308؛ commit التدقيق المثبت للكود هو `78569709818106c104dd155373c6bbd10175881f`، وملفات الحزمة ليست منطقًا أمنيًا.

## حالة الصدق قبل التدقيق

- `INDEPENDENT_SECURITY_AUDIT: NOT_PERFORMED`
- `AUDIT_ENGAGEMENT: NOT_SIGNED`
- `NOT_DEPLOYED / NOT_BROADCAST`
- `VERIFIED != SAFE`

## ما يجب تعبئته قبل الإرسال

استبدل العناصر بين الأقواس في طلب التدقيق ورسالة الإرسال: اسم الجهة المستقبلة، جهة الاتصال، النطاق الزمني، الميزانية/العرض، والاسم القانوني للطرف المتعاقد. لا تُرسل الحزمة مع وعود أمنية غير مثبتة.
