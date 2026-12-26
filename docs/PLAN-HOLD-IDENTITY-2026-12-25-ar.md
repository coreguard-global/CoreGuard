# خطة: ربط مفاتيح سلطة الـ hold بهوية بشرية موثقة وإدارة التدوير والإبطال

**الحالة:** **نُفِّذت المرحلتان PR-A وPR-B:** شهادات هوية موقّعة من مُصدِّق (`CGEP/1:HOLD_IDENTITY`)، `identityAttesters` عند تهيئة الـ lifecycle، `signIdentityClaim` و`holdRequestDigest` و`identityClaimDigest`، ربط `OWNER`/`BACKUP` بـ `subjectId` و`keyId` و`actorId` عند `createHold` بشكل opt-in (`identityRequired` / `identityScheme`)، و`bindAuthorityIdentity` لربط مفتاح قائم على hold موجود بموافقة `BIND_IDENTITY` موقّعة بالمفتاح نفسه + شهادة مُصدِّق مربوطة بـ `holdId` (مع رفض تكرار الربط `IDENTITY_BINDING_ALREADY_VERIFIED`)، فحص الربط والانتهاء عند كل موافقة، اشتراط شهادة جديدة لنفس الشخص عند التدوير، ووسم الربط `KEY_INACTIVE` عند الإبطال، مع تخزين `identityBindings`/`identityEvents` وترقية المخازن القديمة إلى `UNBOUND`، وأُضيف `requestNonce` فريد لكل طلب إنشاء مفعّل الهوية يدخل في `holdRequestDigest` و`identityClaimDigest` ومادة توليد `holdId` للطلبات المفعّلة الهوية (فطلبان بنفس الحقول والوقت وnonce مختلف لا يتعارضان بـ `HOLD_ID_COLLISION`، مع بقاء توليد `holdId` للطلبات غير المفعّلة كما هو) ويُخزَّن على الـ hold، مع رفض النقص أو التكرار (`HOLD_REQUEST_NONCE_REQUIRED` / `HOLD_REQUEST_NONCE_REPLAY`)، واختبارات جديدة وتحديث `docs/CG-HOLD-1.md`. وفي PR-B أُضيف `identityBindingId` و`claimDigest` إلى ملخص الموافقات عند تفعيل الهوية (وفحص `IDENTITY_BINDING_MISMATCH`)، و`reattestAuthorityIdentity` و`revokeIdentityBinding` (بموافقتَي `REATTEST_IDENTITY` و`REVOKE_IDENTITY`)، وربط موافقات `rotateAuthorityKey`/`revokeAuthorityKey` بالهوية وربط أحداث المفاتيح بملخص الموافقة، و`identityStatusResolver` الاختياري الذي يفشل مغلقًا (`IDENTITY_REVOKED` / `IDENTITY_ATTESTATION_EXPIRED` / `IDENTITY_STATUS_UNAVAILABLE`)، مع اختبارات إعادة التصديق والإبطال والـ resolver والاستمرارية. **لم تُنفّذ بعد:** `TRANSFER_AUTHORITY` وتكامل مزوّد WebAuthn/OIDC حقيقي أو KMS أو قائمة إبطال خارجية (hook الـ resolver فقط موجود). الإيصال المرجعي v1 ومرساته لم تُمس.
**المدخلات:** `packages/hold-lifecycle/index.mjs` (الموافقات الموقّعة Ed25519، سجل المفاتيح لكل hold، `rotateAuthorityKey` / `revokeAuthorityKey`)، `docs/CG-HOLD-1.md`، `docs/REVIEW-2026-12-24-ar.md`.
**الحد الثابت:** الإيصال المرجعي v1 (`examples/transfer/receipt-valid.json`، sha256 `dae65025…82669`) و`verify-bundle.json` و`scripts/anchor-proof.json` لا تُلمس بايتًا. الخطة مضافة فوق `CG-HOLD/1` بشكل اختياري (opt-in) ولا تغيّر سلوك الـ holds القائمة.

---

## 1. الفجوة التي تحلها الخطة

المنفَّذ حاليًا يعطي **مصادقة مفتاح** قوية: مفتاح المالك/الاحتياطي يُسجَّل على الـ hold، وكل موافقة توقيع Ed25519 مربوط بالـ hold والفاعل و`keyId` والإجراء، والتدوير والإبطال مربوطان بالـ hold والموافقات. لكن:

- جذر الثقة هو المفتاح العام الذي يمرّره مستدعي `createHold`. لو خُدع المستدعي وسجّل مفتاح مهاجم، سيقبل الفحص توقيع المهاجم.
- لا يوجد إثبات أن `ownerId` أو `backupOwnerId` يمثّل **شخصًا بشريًا موثّقًا** (Subject) عبر مزوّد هوية أو شهادة موقّعة مستقلة.
- لا توجد حالة هوية لكل دور (`VERIFIED` / `EXPIRED` / `REVOKED`) تُفحص عند كل موافقة، ولا آلية لإعادة التصديق أو نقل الدور لشخص آخر.
- التدوير والإبطال يعملان داخل الـ hold فقط؛ لا يوجد ربط بين المفتاح الجديد ونفس الشخص الموثّق، ولا استعلام عن إبطال هوية/مفتاح من مصدر خارجي.

---

## 2. الأهداف وغير الأهداف

**الأهداف:**
1. ربط دور `OWNER` ودور `BACKUP` في كل hold بهوية بشرية موثّقة عبر شهادة هوية موقّعة من مُصدِّق مستقل (`identityAttester`) مع ربط صريح ببصمة المفتاح (`keyId`) وبالـ hold.
2. إبقاء السلوك الحالي كما هو افتراضيًا: الـ holds القديمة والاختبارات الـ 22 الحالية لا تتأثر، والتفعيل opt-in.
3. إدارة دورة حياة الهوية والمفتاح معًا داخل `hold-lifecycle`: الربط، إعادة التصديق، التدوير مع شهادة جديدة لنفس الشخص، الإبطال، انتهاء صلاحية الشهادة، واستدعاء فحص حالة خارجي يفشل مغلقًا.
4. سجل أحداث موقّع/قابل للتحقق (`identityEvents`) مربوط بالـ hold وبملخصات الموافقات والشهادات، ومستمر مع التخزين.
5. عدم المساس بالإيصال المرجعي v1 ولا المرساة الحالية ولا حزمة v2.

**غير الأهداف (معلنة صراحة):**
- دمج مزوّد هوية حقيقي (OIDC/SSO/WebAuthn) أو KMS/HSM أو نشر شبكة في هذا المستودع.
- إثبات هوية قانوني أو KYC/AML، أو تخزين بيانات شخصية خام.
- استرجاع قسري عند فقدان المفتاحين أو المصدّق؛ يبقى fail-closed.
- تعديل `docs/RC-MANIFEST` أو الإيصال v1 أو ملفات المرساة.

---

## 3. القرارات التصميمية المقترحة

### 3.1 فصل «شهادة الهوية» عن «مفتاح السلطة»

كل دور يحمل سجلين منفصلين مترابطين:

- **مفتاح السلطة** (الموجود حاليًا في `authorityKeys[role]`): `{ keyId, publicKey, status: ACTIVE|ROTATED|REVOKED, ... }`. هو الذي يوقّع الموافقات.
- **ربط الهوية** (جديد): `identityBindings[role]` بالحقول: `bindingId`, `role`, `subjectId` (معرّف مستعار ثابت للشخص), `keyId`, `provider`, `assurance`, `evidenceDigest` (هاش مرجع ملف/سجل التحقق، لا البيانات الخام), `claimDigest`, `attesterId`, `issuedAt`, `expiresAt`, `status` (`VERIFIED` / `UNBOUND` / `SUPERSEDED` / `EXPIRED` / `REVOKED` / `KEY_INACTIVE`), وتواريخ الإنهاء والسبب.

**القاعدة:** الموافقة لا تثبت أن المفتاح مملوك لشخص موثّق إلا إذا وُجد `identityBinding` لحالته `ACTIVE` وبـ `keyId` الموقّع نفسه وبـ `subjectId` صالح وغير منتهٍ. شهادة الهوية لا توقّع موافقة صرف/إغلاق بنفسها؛ فصل الواجبات يمنع المصدّق من تحريك الـ hold منفردًا.

### 3.2 شهادة الهوية الموقّعة (بدل الثقة في حقول يرسلها المستدعي)

يُسجَّل في `createHoldLifecycle` قائمة مفاتيح مصدّقين موثوقين: `identityAttesters: [{ attesterId, publicKey }]` (Ed25519 SPKI PEM، تُتحقق عند التهيئة، ومفتاح المصدّق لا يُقرأ أبدًا من الـ hold أو من `authority`). الشهادة كائن موقّع بالمجال `CGEP/1:HOLD_IDENTITY` والإصدار `CG-HOLD/1`، وملخصها يشمل:

- `attesterId`, `role` (`OWNER`/`BACKUP`), `subjectId`, `keyId` (بصمة مفتاح السلطة الذي ستُربط به الهوية), `provider`, `assurance`, `evidenceDigest`, `issuedAt`, `expiresAt`؛
- للربط عند الإنشاء: `requestNonce` فريد للطلب (نص غير فارغ يختاره المستدعي، مثل hex عشوائي 128-bit أو UUID) و`requestDigest` (هاش حقول طلب الـ hold والمفاتيح و`requestNonce`) لأن `holdId` لم يوجد بعد؛
- للربط/إعادة التصديق/التدوير على hold قائم: `holdId` مباشرة.

`assurance` له ثلاث درجات معلنة: `DECLARED` (مرفوضة للربط)، `ATTESTED` (شهادة موقّعة من مصدّق مسجّل، وهي المتاحة مرجعيًا في هذا المستودع المحلي)، `VERIFIED` (تتطلب مزوّد تحقق حقيقي؛ تبقى adapter مستقبلي). لا يُدّعى `VERIFIED` بلا مزوّد.

المصدّق لا يوقّع `RELEASE`/`CLOSE`/`REFUND`/`ACK_ESCALATION` ولا يغيّر مفاتيح الـ hold؛ دوره إصدار شهادة الهوية فقط.

### 3.3 التفعيل الاختياري (opt-in) وحفظ التوافق

- `createHold` يستمر بقبول `ownerPublicKey`/`backupOwnerKey` كما هو. إن لم تُمرَّر شهادات هوية: الـ hold يحمل `identityScheme: "UNBOUND"` و`identityBindings.[role].status = "UNBOUND"`، وسلوكه الحالي لا يتغير.
- التفعيل عبر `createHold({ identityRequired: true, ownerIdentityClaim, backupIdentityClaim })` أو عبر حقل `identityScheme: "CG-HOLD/1:IDENTITY1"` على الـ hold. عندها يُشترط ربط هوية `VERIFIED` للدور قبل أي `releaseHold` / `closeHold` / `acknowledgeEscalation` / `rotateAuthorityKey` / `revokeAuthorityKey` الخاص بذلك الدور، وإلا يفشل الفحص مغلقًا بـ `HOLD_IDENTITY_UNVERIFIED`.
- الـ holds المنشأة سابقًا في مخزن JSON تُرقَّى عند التحميل إلى `UNBOUND` دون تغيير سلوكها. لا هجرة إجبارية.

بدائل مرفوضة:
- إلزام الهوية لكل الـ holds: يكسر الاختبارات والسلوك القائم بلا حاجة.
- قبول حقول هوية داخل `authority` أو داخل الـ hold بلا توقيع مصدّق: يعيد مشكلة «تصريح ذاتي».
- فحص شبكي متزامن عند كل موافقة بلا حالة محلية: غير حتمي وغير قابل للعمل offline؛ البديل هو استعلام حالة اختياري يفشل مغلقًا (بند 3.6).

### 3.4 ربط الموافقات بالهوية

- ملخص موافقات الإجراءات العادية يبقى كما هو (مربوط بـ `holdId`, `actorId`, `keyId`, `action`, `disposition`/`eventId`, `reason`, النافذة الزمنية).
- عند تفعيل `identityScheme` على الـ hold، يُضاف إلى ملخص الموافقة `identityBindingId` (معرّف ربط الهوية الفعّال للمفتاح الموقّع). أي موافقة وُقّعت قبل إعادة الربط/التدوير لا تصلح بعده (`IDENTITY_BINDING_MISMATCH`).
- موافقة إجراء `BIND_IDENTITY` (أو `REATTEST_IDENTITY`) تحمل `claimDigest` و`subjectId`، وتُوقّع بالمفتاح الفعّال لنفس الدور (إثبات حيازة المفتاح وموافقة الشخص) **بالإضافة** إلى شهادة المصدّق على نفس `keyId` و`subjectId`. الشهادتان مطلوبتان معًا.
- موافقة `ROTATE_KEY` عند تفعيل الهوية تحمل `newKeyId` و`newIdentityClaimDigest` و`subjectId`، وتشترط أن يكون `subjectId` هو نفسه `subjectId` الفعّال للدور. تغيير الشخص ليس تدويرًا؛ يحتاج إجراء منفصلًا `TRANSFER_AUTHORITY` (مقترح لمرحلة لاحقة: موافقة الدور الحالي + شهادة وإثبات حيازة من الشخص الجديد + إبطال ربط القديم).
- موافقة `REVOKE_KEY` الحالية تبقى كما هي؛ عند تنفيذها يتحول ربط هوية المفتاح المُبطَل إلى `KEY_INACTIVE` (لا إبطال للشخص في الـ holds الأخرى).

### 3.5 إدارة التدوير والإبطال داخل hold-lifecycle

| العملية | من يوقّع | الشروط الإضافية المقترحة | الأثر على الهوية |
|---|---|---|---|
| `bindAuthorityIdentity({ holdId, role, claim, authority })` | المفتاح الفعّال للدور (موافقة `BIND_IDENTITY`) + مصدّق الهوية (شهادة `HOLD_IDENTITY`) | `claim.keyId` = مفتاح الدور الفعّال؛ `claim.holdId` = الـ hold؛ `assurance` مقبولة (`ATTESTED` على الأقل)؛ `expiresAt` مستقبلي؛ `subjectId` مختلف بين المالك والاحتياطي افتراضيًا | ينشئ ربطًا `VERIFIED` ويسجّل `BIND_IDENTITY` في `identityEvents` |
| `reattestAuthorityIdentity({ holdId, role, claim, authority })` | المفتاح الفعّال (موافقة `REATTEST_IDENTITY` مربوطة بالربط الحالي) + مصدّق | نفس `subjectId` ونفس `keyId`؛ الشهادة الجديدة سارية؛ يعمل للربط المنتهي أو `REVOKED` | يستبدل الربط القديم (`SUPERSEDED`) بـ `bindingId` و`claimDigest` جديدين ويبقي التاريخ |
| `rotateAuthorityKey({ role, newPublicKey, newIdentityClaim?, authority, reason })` | المفتاح الفعّال لدور المالك أو الاحتياطي (كما هو الآن) | لو الهوية مفعّلة: شهادة مصدّق جديدة للمفتاح الجديد بنفس `subjectId`؛ لا إعادة استخدام مفتاح مُبطَل (`KEY_ALREADY_REGISTERED` كما هو) | القديم `ROTATED` وربطه `SUPERSEDED`؛ الجديد `ACTIVE` وربطه `VERIFIED` |
| `revokeAuthorityKey({ role, authority, reason })` | المفتاح الفعّال لدور المالك أو الاحتياطي (كما هو الآن) | المفتاح المستهدف فعّال | يتحول ربطه إلى `KEY_INACTIVE`؛ المفتاح `REVOKED` نهائيًا للـ hold |
| `revokeIdentityBinding({ holdId, role, authority, reason })` | المفتاح الفعّال لدور المالك أو الاحتياطي (موافقة `REVOKE_IDENTITY`) | لا يغيّر المفتاح نفسه | الربط `REVOKED`؛ موافقات ذلك الدور تفشل `IDENTITY_REVOKED` حتى إعادة التصديق أو التدوير بشهادة جديدة |
| إبطال من المصدّق/المزوّد | خارج `authority` (استعلام حالة) | `identityStatusResolver` يُرجع `REVOKED` أو `UNKNOWN` أو خطأ | يفشل مغلقًا فورًا (`IDENTITY_REVOKED` / `IDENTITY_STATUS_UNAVAILABLE`) |

**قواعد fail-closed جديدة مقترحة:** `IDENTITY_ATTESTER_UNCONFIGURED`، `INVALID_IDENTITY_ATTESTATION`، `IDENTITY_ATTESTATION_EXPIRED`، `IDENTITY_KEY_MISMATCH`، `IDENTITY_SUBJECT_MISMATCH`، `IDENTITY_BINDING_MISMATCH`، `HOLD_IDENTITY_UNVERIFIED`، `IDENTITY_REVOKED`، `IDENTITY_STATUS_UNAVAILABLE`، `DUPLICATE_IDENTITY_SUBJECT`. تبقى أكواد `CG-HOLD/1` الحالية كما هي.

**ترتيب الفحص المقترح في `authorityDenial`:** شكل `authority` ← صحة النافذة الزمنية ← الفاعل مسموح ← وجود المفتاح وحالته (`ACTIVE` / `HOLD_KEY_REVOKED`) ← ربط الهوية وحالته (إن كانت الهوية مفعّلة) ← استعلام حالة المزوّد إن وُجد ← التحقق من التوقيع. أي فشل في أي خطوة يعيد كودًا صريحًا دون كشف تفاصيل إضافية.

### 3.6 إبطال الهوية عالميًا واستعلام الحالة (اختياري، يفشل مغلقًا)

- `createHoldLifecycle` يقبل دالة مضافة `identityStatusResolver(binding) → { status: "ACTIVE"|"REVOKED"|"EXPIRED"|"UNKNOWN", checkedAt }` (اختيارية). في غيابها يُعتمد فقط على صلاحية الشهادة المخزّنة وسجل المفاتيح المحلي.
- عند وجودها، تُستدعى في كل موافقة على hold مفعّل الهوية. القيمة `REVOKED` → `IDENTITY_REVOKED`؛ `UNKNOWN` أو رمي استثناء أو شكل غير صالح → `IDENTITY_STATUS_UNAVAILABLE` (fail closed).
- في الإنتاج يمكن أن تستعلم الدالة عن قائمة إبطال المزوّد (Status List/CRL) أو OIDC/WebAuthn؛ في الاختبارات تُستبدل بدالة حتمية. لا اتصال شبكي داخل الحزمة.
- إبطال المصدّق نفسه (تسريب مفتاح المصدّق): تُدار مفاتيح المصدّقين في إعداد `createHoldLifecycle` بموافقة المالك خارج الـ holds؛ يُوثَّق إجراؤها كإجراء تشغيلي، ولا يستطيع مصدّق مُبطَل ربط هوية جديدة. لا يوجد «مصدّق خارق» يحرّر الـ holds.

### 3.7 الخصوصية والتخزين

- يُخزَّن `subjectId` معرّفًا مستعارًا (مثل `sub_<hash>` من المزوّد) و`evidenceDigest` وبصمة الشهادة فقط؛ لا أسماء ولا بريد ولا مستندات هوية خام.
- أحداث `identityEvents` تُضاف إلى تخزين الـ hold JSON مع `approvalDigest` و`claimDigest` و`authority` الموقّعة، وتُحمَّل كما هي. تُوثَّق مدة الاحتفاظ وسياسة الحذف كمسؤولية تكامل خارجية.

---

## 4. شكل البيانات المقترح (وصفي، غير منفّذ)

- إعداد الـ lifecycle: `identityAttesters` (قائمة `{ attesterId, publicKey }`) و`identityStatusResolver` اختياري.
- على الـ hold: `identityScheme` (`UNBOUND` افتراضيًا أو `CG-HOLD/1:IDENTITY1`)، `identityRequired` منطقي، `requestNonce` (لبطلب الإنشاء المفعّل الهوية)، `identityBindings: { OWNER, BACKUP }`، `identityEvents: []`.
- في `authorityKeys[role]`: إضافة اختيارية `subjectId` و`identityBindingId` لكل إدخال مفتاح.
- في `identityEvents`: `{ eventId, holdId, action: BIND_IDENTITY|REATTEST_IDENTITY|ROTATE_KEY|REVOKE_KEY|REVOKE_IDENTITY|EXPIRE_IDENTITY, role, subjectId, keyId, previousKeyId, newKeyId, approvalDigest, claimDigest, attesterId, reason, at, authority }`.

---

## 5. مراحل التنفيذ المقترحة (كل مرحلة PR صغير، قابلة للتراجع)

**PR-A — نموذج شهادة الهوية والربط (opt-in فقط)**
- إضافة التحقق من شهادة `HOLD_IDENTITY` وتوقيع المصدّق، `bindAuthorityIdentity`، التحقق من `requestDigest` عند الإنشاء، حقول الربط والتخزين، وترقية المخزن القديم إلى `UNBOUND`.
- لا تغيير في قرارات `releaseHold`/`closeHold`/`acknowledgeEscalation` للـ holds غير المفعّلة.
- اختبارات: شهادة صالحة، توقيع مصدّق مزوّر، مصدّق غير مسجّل، انتهاء الشهادة، عدم تطابق `keyId`، تكرار `subjectId` بين المالك والاحتياطي، بقاء الـ 22 اختبارًا الحالية خضراء.

**PR-B — ربط الموافقات والتدوير والإبطال بالهوية (منفّذة)**
- إضافة `identityBindingId`/`claimDigest` إلى ملخص الموافقات عند التفعيل، `reattestAuthorityIdentity`، `revokeIdentityBinding`، ربط `rotateAuthorityKey` بشهادة جديدة لنفس `subjectId`، ربط `revokeAuthorityKey` بحالة `KEY_INACTIVE`، ودمج `identityStatusResolver`.
- اختبارات: منع الموافقة قبل الربط (`HOLD_IDENTITY_UNVERIFIED`)، منع تدوير لشخص مختلف (`IDENTITY_SUBJECT_MISMATCH`)، إعادة التصديق، إبطال الربط يمنع الموافقات (`IDENTITY_REVOKED`)، `UNKNOWN` من resolver يفشل مغلقًا، إعادة الاستخدام بعد إعادة الربط (`IDENTITY_BINDING_MISMATCH`)، استمرارية بعد إعادة التحميل.

**PR-C — الوثائق والعروض وإعادة التثبيت**
- تحديث `docs/CG-HOLD-1.md` (نموذج الهوية والحدود)، `docs/REVIEW-2026-12-24-ar.md`، `README.md` إن لزم، وتحديث هذه الخطة بحالة «منفّذة».
- تحديث `prototypeStatus()` بصدق: يبقى `identityBinding` مثلًا `"IMPLEMENTED_IN_PROCESS"` فقط بعد وجود شيفرة واختبارات، ويُذكر أن `VERIFIED` الحقيقية تحتاج مزوّدًا.
- إعادة تشغيل سلسلة إعادة تثبيت الأرقام (لقطة الحالة، أرقام الوثائق، سجلات ladder، مركز الثقة) بعد اختبار كامل أخضر.
- الحفاظ على اختبارات جمود الإيصال v1 والمرساة كما هي، وعدم تعديل أي ملف من جدول المجمّدات.

**PR-D — تكامل إنتاجي (بوابة المالك، خارج نطاق هذا المستودع)**
- adapter حقيقي لمزوّد هوية (OIDC/WebAuthn) وقائمة إبطال خارجية وKMS/HSM، وإجراء تشغيل لتدوير مفاتيح المصدّقين وتوثيق هوية بشرية. لا يُدّعى أي `VERIFIED` حقيقي قبل وجوده.

---

## 6. المخاطر والتخفيف

| الخطر | التخفيف المقترح |
|---|---|
| مصدّق مزوّر أو مفتاح مصدّق مسروق | قائمة مفاتيح مصدّقين مغلقة عند تهيئة الـ lifecycle، و`attesterId` + `keyId` داخل الملخص، وفصل المصدّق عن التوقيع على الموافقات، وعدم قبول أي مفتاح من الـ hold أو `authority` |
| شخص واحد يسيطر على المالك والاحتياطي | اشتراط اختلاف `subjectId` بين الدورين افتراضيًا (`DUPLICATE_IDENTITY_SUBJECT`) |
| كسر المستدعين الحاليين | التفعيل opt-in؛ الـ holds القديمة `UNBOUND` بسلوكها الحالي؛ اختبارات الانحدار الـ 22 واختبارات v1 |
| انقطاع مزوّد الهوية أو رد غير معروف | `identityStatusResolver` يفشل مغلقًا (`UNKNOWN` → `IDENTITY_STATUS_UNAVAILABLE`)؛ يمكن قبول حالة مخزّنة حتى `expiresAt` بشرط توثيق المقايضة |
| تسرّب بيانات شخصية | تخزين `subjectId` مستعار + `evidenceDigest` فقط، بلا بيانات خام |
| تدوير المفتاح يغيّر الشخص بصمت | تدوير يشترط نفس `subjectId`؛ نقل الدور إجراء منفصل لاحقًا بموافقتين وشهادة جديدة |
| فقدان المفتاحين أو المصدّق | fail-closed؛ لا مسار تجاوز داخل `hold-lifecycle`؛ أي إجراء طارئ يبقى قرار مالك خارجيًا وموثقًا وليس ميزة مخفية |
| تعارض مع الإيصال v1 أو المرساة | الخطة لا تمس `examples/transfer/*` ولا `scripts/anchor-proof.json` ولا `examples/state-pinning-v2/*`؛ اختبارات الجمود الحالية تستمر كحارس |

---

## 7. تعريف الإنجاز عند التنفيذ (لاحقًا)

- كل hold مفعّل الهوية لا يمكن تحريره/إغلاقه/إقرار تصعيده إلا بمفتاح فعّال مرتبط بهوية `ACTIVE` موثّقة بمصدّق مسجّل، وكل فشل يعطي كودًا صريحًا fail-closed.
- التدوير يتطلب شهادة جديدة لنفس الشخص، والإبطال يوقف الموافقات الموقّعة بالمفتاح أو الربط المُبطَل، والاستعلام الخارجي `UNKNOWN`/`REVOKED` يوقف الموافقات.
- الربط والشهادات والأحداث قابلة للتحقق من جديد وباقية بعد إعادة التحميل، والـ holds القديمة لم تتغير.
- التوثيق يفرّق بوضوح بين `ATTESTED` المحلي و`VERIFIED` الإنتاجي، ولا يدّعي مزوّد هوية أو KMS غير موجود.
- الإيصال المرجعي v1 و`verify-bundle.json` و`scripts/anchor-proof.json` و`examples/state-pinning-v2/*` بايتاتها كما هي، والاختبار الكامل والبوابات خضراء.
