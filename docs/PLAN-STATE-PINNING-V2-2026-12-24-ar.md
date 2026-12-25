# خطة تنفيذ: قاعدة تثبيت الحالة من الإصدار الثاني (CGEP/1:STATEPIN2)

**الحالة:** نُفِّذت المراحل PR1–PR3 (قاعدة v2 الاختيارية، الإيصال المرجعي v2 وأدلته `examples/state-pinning-v2/`، مولّد حتمي، اختبارات الحماية، والوثائق). ونُفِّذت PR4 لمسار `guard.verify`: صار طلب `simulation` الصريح المختلف عن التنفيذ شرطًا لتوليد أي إيصال مشتق، وكل إيصال مشتق يحمل علامة v2، والقوالب والعروض والاختبارات اتحدثت. v2 حاليًا `UNANCHORED / Anchor NOT_RUN`؛ PR5 (الإرساء بموافقة المالك) لم يُنفَّذ بعد. راجع `docs/STATE-PINNING-V2.md`.
**المدخلات:** مراجعة 2026-12-24 (البند 4.1)، `examples/transfer/receipt-valid.json`، `packages/verifier/index.js`، `packages/sdk/guard.js`، `packages/evidence/index.js`، مرساة نوفمبر على Core Mainnet.
**الحد الثابت:** `VERIFIED ≠ SAFE`. القاعدة تثبت تطابق التثبيت بين الإيصال والأثر، ولا تدّعي تنفيذًا أو سلامة.

---

## 1. المشكلة التي تحلها الخطة

`verifyStatePinning()` الحالية تفحص **وجود** الحقول فقط:

- لا تربط `execution.blockHash` و`execution.blockNumber` بحقول الإيصال العليا (`blockHash` / `blockNumber`).
- لا تربط `execution.*` بكتلة الأثر (`trace.blockHash` / `trace.blockNumber`).
- لا ترفض أن تكون بصمة المحاكاة مطابقة لبصمة التنفيذ (وهو ما يفعله `guard.verify` حاليًا عند غياب محاكاة صريحة).
- لا تتحقق من شكل الهاش/رقم الكتلة، ولا من تطابق تثبيت الحزمة (`evidenceRoot`) مع حقول الإيصال.

في الإيصال المرجعي الحالي: `execution.blockHash` يساوي `0xbbbb…bbbb` بينما `receipt.blockHash` و`trace.blockHash` يساويان `0x000…00bb`. الإيصال مثبت على السلسلة (`receiptId = 0xd4ddd022…`) ومذكور في `docs/rc-manifest-2026-09-19.json`، لذلك **لا تُعدَّل بايتاته**.

---

## 2. القرارات التصميمية

### 2.1 التفعيل الاختياري (opt-in) بدل الكسر

- يُضاف حقل اختياري إلى الإيصال: `statePinningScheme: "CGEP/1:STATEPIN2"`.
- الإيصالات التي لا تحمل الحقل تبقى على الفرع القديم (فحص الوجود) بلا أي تغيير في النتيجة أو نص التفاصيل. لذلك:
  - الإيصال المرجعي الحالي `0xd4ddd022…` يظل `VERIFIED` بنفس الفحوص.
  - المرساة الحالية وأدلتها تظل صالحة حرفيًا.
  - كل الاختبارات والمخرجات التي تلتقط نص `STATE_PINNING` القديم لا تتأثر.
- الحقل الجديد يدخل في حمولة الإيصال، فيغيّر `receiptId` لأي إيصال جديد يعلن v2. هذا مقصود: الإيصال v2 التزام جديد مستقل.

**بدائل مرفوضة:**
- جعل v2 إلزاميًا للجميع: يكسر التحقق من الإيصال المثبت على السلسلة ومن المراسي السابقة.
- فحص باسم جديد `STATE_PINNING_V2`: يغيّر تعريف المستويات (`REQUIRED_BY_LEVEL`) ويستلزم تعديل محاكاة المستندات؛ الإبقاء على اسم `STATE_PINNING` مع تفاصيل تسمّي القاعدة المكسورة أبسط وأقل أثرًا.
- وضع العلامة في حزمة الأدلة فقط: الإيصال يجب أن يعلن القاعدة التي يحكم بها على نفسه؛ حزمة الأدلة تُفحص إضافيًا في القاعدة R5.

### 2.2 القواعد الخمس (R1–R5)

عند وجود `statePinningScheme === "CGEP/1:STATEPIN2"` في الإيصال:

| القاعدة | الشرط | الفشل |
|---|---|---|
| R1 | وجود `simulation` و`execution` مع `blockNumber` و`blockHash` بشكل صالح: `blockHash` = `0x` + 64 خانة سداسية عشرية، `blockNumber` = عدد عشري قانوني بلا أصفار بادئة | `FAIL` — `STATE_PINNING_MALFORMED` |
| R2 | `execution.blockHash` يطابق `receipt.blockHash` (مقارنة بعد التوحيد لحالة الأحرف)، و`execution.blockNumber` يطابق `receipt.blockNumber` | `FAIL` — `STATE_PINNING_EXECUTION_BLOCK_MISMATCH` أو `..._NUMBER_MISMATCH` |
| R3 | الأثر مُمرَّر، و`trace.blockHash` و`trace.blockNumber` يطابقان `execution.*` | `trace` غائب: `NOT_RUN` من غير كود فشل (ولا مخالفات)، والتفاصيل: «State pinning requires the trace (CGEP/1:STATEPIN2): trace block binding not checked». لأن `STATE_PINNING` مطلوب في L0+ يصبح الحكم `UNVERIFIED`، لا `VERIFIED`. عدم تطابق: `FAIL` — `STATE_PINNING_TRACE_BLOCK_MISMATCH` أو `..._NUMBER_MISMATCH` |
| R4 | تثبيت المحاكاة يختلف عن تثبيت التنفيذ في **الهاش ورقم الكتلة معًا**: `simulation.blockHash !== execution.blockHash` و`simulation.blockNumber !== execution.blockNumber` | `FAIL` — `STATE_PINNING_SIMULATION_EQ_EXECUTION_HASH` أو `..._NUMBER` |
| R5 | عند تمرير حزمة الأدلة: `evidenceBundle.execution.*` و`evidenceBundle.simulation.*` يطابقان حقول الإيصال (بعد التوحيد) | `FAIL` — `STATE_PINNING_EVIDENCE_PIN_MISMATCH` |

ملاحظات:
- `STATE_PINNING` تبقى في `REQUIRED_BY_LEVEL` كما هي. أي `FAIL` (حتى في فحص اختياري) يجعل الحكم `INVALID` وفق `evaluateCheckVerdict`؛ وأي `NOT_RUN` في فحص مطلوب يجعله `UNVERIFIED`.
- الإيصال v2 يحتاج الأثر للتحقق. هذا سلوك مقصود: لا `VERIFIED` بمستوى L0 أو أعلى لإيصال v2 بلا أثر يثبت الكتلة.
- إيصال بلا محاكاة حقيقية (مثل مخرجات WS-4 التي تعلن `SIMULATION NOT_RUN`) **لا يحمل** علامة v2؛ يبقى على مسار `Execution Attestation`. قاعدة تعريف «بلا محاكاة» تُترك لإصدار لاحق (v3) بدل خلطها هنا.
- تفصيل الفحص يذكر القاعدة المكسورة واسم الحقل والقيمتين المتوقعة والملاحظة، بنفس أسلوب `POLICY_EVAL` و`INTENT_EXECUTION_BINDING`.

---

## 3. تغييرات الملفات

### 3.1 `packages/verifier/index.js`
- تصدير ثابت: `export const STATE_PINNING_SCHEME_V2 = "CGEP/1:STATEPIN2";`
- تغيير التوقيع الداخلي إلى `verifyStatePinning(receipt, trace, evidenceBundle)` وإرجاع كائن `{ result, detail, violations }` بدل قيمة منطقية:
  - بلا علامة v2: نفس فحص الوجود القديم → `PASS` أو `FAIL` بنفس نص التفاصيل الحرفي (`State pinning is consistent` / `State pinning inconsistency detected`).
  - مع علامة v2: تطبيق R1–R5 بالترتيب، وجمع كل الانتهاكات في `violations`.
- موضع النداء (~السطر 365): تمرير `trace` و`evidenceBundle` الموجودين أصلًا في `verifyReceipt`.
- استخدام دوال التطبيع الموجودة: `canonicalUintString` من `@coreguard/canonical` إن ناسبت، أو regex محلي صريح؛ لا دوال جديدة في الحزمة الأساسية.
- لا تغيير في `REQUIRED_BY_LEVEL` ولا في `OPTIONAL_CHECKS_V`.

### 3.2 `packages/evidence/index.js`
- إضافة باراميتر اختياري `statePinningScheme` إلى `createReceipt`، ويُضاف للحقل فقط عند تمريره (بنفس نمط `traceAvailability` و`levelReason`)، مع تحقق: القيمة المقبولة حاليًا `"CGEP/1:STATEPIN2"` فقط، وغيرها يرمي `TypeError`.
- لا تغيير في السلوك عند غياب الباراميتر (الإيصالات القديمة تبقى بنفس البايتات).

### 3.3 `packages/sdk/guard.js`
- **المرحلة الأولى (مع PR1):** لا تغيير سلوكي. إن مرر المستدعي `simulation` صريحًا ومختلفًا عن التنفيذ، يجوز إضافة العلامة v2 على الإيصال المشتق. بلا `simulation` يبقى الإيصال بلا علامة (المسار القديم) حتى لا تنكسر قوالب `templates/integration` و`quickstart`.
- **المرحلة الرابعة (بعد تثبيت v2 والمرساة الجديدة):** إلزام `inputs.simulation` الساعة/الكتلة في مسار الاشتقاق، وإصدار الإيصالات المشتقة بعلامة v2، وتحديث القوالب والعروض لتقديم تثبيت محاكاة حقيقي. أي استدعاء بلا محاكاة يصبح خطأ مدخلات صريحًا بدل إيصال `STATE_PINNING` مرفوض.

### 3.4 `packages/execution/index.js`
- بلا تغيير في PR1. `buildEvidenceReceipt` يبقى يشترط تثبيت محاكاة حقيقيًا؛ يمكن لاحقًا (اختياري) إضافة علامة v2 لإيصالاته عند تمرير `simulation` صريح.

### 3.5 مولّد الإيصال المرجعي v2
- سكربت جديد `scripts/build-state-pinning-v2-golden.mjs` (حتمي، صفر اعتماديات):
  - يقرأ `examples/transfer/intent.json` و`policy.json` و`trace.json` (بلا تعديل أيٍّ منها).
  - يبني حزمة أدلة جديدة: `simulation { blockNumber: "123450", blockHash: "0xcccc…" }`، `execution { blockNumber: "123456", blockHash: trace.blockHash = 0x000…00bb }`، `stateDeltaHash` حقيقي محسوب بـ `hashStateDelta(computeCanonicalStateDelta(trace))` مع `stateDeltaScheme: "CGEP/1:STATEDELTA"`، و`evidenceRoot` جديد.
  - يستدعي `createReceipt` بساعة مثبتة (`now: () => 1789017669 * 1000`) وبـ `statePinningScheme: "CGEP/1:STATEPIN2"`، ويُخرج إيصالًا متسقًا: الحقول العليا `blockHash`/`blockNumber` = `0x000…00bb`/`123456` = `execution.*` = `trace.*`، والمحاكاة مختلفة.
  - يُخرج الملفات إلى `examples/state-pinning-v2/`: `receipt-valid.json` و`verify-bundle.json` (ويُدرج `receiptId` داخل الكائن outer وفي الحمولة كما في النمط الحالي). تشغيل السكربت مرتين يعطي بايتات متطابقة.
  - لا يكتب فوق أي ملف قائم، ويرفض العمل إذا كان مجلد الإخراج يحتوي ملفات مختلفة (مثل عقد المولّدات الأخرى) إلا مع `--force`.
- توسيع `test/ci/deterministic-receipts.test.js` ليشمل ملفات `examples/state-pinning-v2` وتشغيل المولّد مرتين.

### 3.6 الاختبارات

**ملف جديد `test/anchor/state-pinning-v2.test.js`** (اختبارات وحدة على `verifyReceipt` مع إيصال مبني في الاختبار وإعادة حساب `receiptId` بعد أي تحريف حتى يكون الفشل من `STATE_PINNING` لا من الالتزام):
1. إيصال v2 صالح + أثر مطابق + حزمة مطابقة → `STATE_PINNING PASS` و`VERIFIED`.
2. تحريف `execution.blockHash` وحده (مع إعادة حساب `receiptId`) → `FAIL` برمز `EXECUTION_BLOCK_MISMATCH` → `INVALID`.
3. تحريف `execution.blockNumber` → `FAIL` برمز `NUMBER_MISMATCH`.
4. `receipt.blockHash` يخالف `execution.blockHash` → `FAIL` (R2).
5. أثر بكتلة مختلفة → `FAIL` (R3)؛ أثر غائب → `NOT_RUN` → `UNVERIFIED` وليس `VERIFIED`.
6. `simulation` مطابق للتنفيذ في الهاش فقط، ثم في الرقم فقط، ثم في كليهما → `FAIL` برمز R4 المناسب.
7. هاش غير سداسي/طول غلط ورقم كتلة غير قانوني → `FAIL` برمز `MALFORMED`.
8. حزمة أدلة بتثبيت تنفيذ أو محاكاة مخالف → `FAIL` برمز `EVIDENCE_PIN_MISMATCH` (R5).
9. الإيصال المرجعي v1 (`examples/transfer/receipt-valid.json` + `verify-bundle.json` + trace) ما زال `VERIFIED` و`STATE_PINNING PASS` بنفس التفاصيل القديمة.
10. إيصال بعلامة `statePinningScheme` غير معروفة → يبقى على المسار القديم أو يُرفض في `createReceipt`؛ يُثبت سلوك `createReceipt` بالرمي.
11. الإيصال المرجعي v2 الصالح → `VERIFIED` مع `STATE_PINNING PASS` و`STATE_DELTA_CANONICAL PASS`.
12. اختبار سلوك `guard.verify`: مع محاكاة صريحة مختلفة → علامة v2 و`VERIFIED`؛ بلا محاكاة (المرحلة الأولى) → بلا علامة ويبقى `VERIFIED`؛ بعد المرحلة الرابعة → رفض بلا محاكاة.

**ملف جديد `test/ci/golden-v1-anchor-immutability.test.js`:**
- يثبت أن الإيصالات والأدلة المجمّدة لم تتغير بايتًا (قيم sha256 أدناه)، وأن `scripts/anchor-proof.json` و`scripts/live-anchor-planned.json` و`evidence/gate-3.6-november-mainnet-anchor-2026-11-17.json` ما زالت تشير إلى `0xd4ddd022…`، وأن `docs/rc-manifest-2026-09-19.json` ما زال يثبّت هاش `receipt-valid.json`.
- أي تعديل مستقبلي على الإيصال المرجعي v1 يفشل هذا الاختبار برسالة تذكر المرساة.

### 3.7 الوثائق والتوليد
- `spec/verification-levels.md`: تحديث وصف `STATE_PINNING` ليقول «v1: وجود الحقول؛ v2 (بعلامة `CGEP/1:STATEPIN2`): ربط التنفيذ بالإيصال والأثر ورفض تساوي المحاكاة مع التنفيذ».
- `docs/STATE-PINNING-V2.md` (جديد): المواصفة التفصيلية للقواعد والأخطاء والهجرة.
- `docs/STATUS.md`: صف جديد «v2 golden receipt: `UNANCHORED / Anchor NOT_RUN`» مع `receiptId` الجديد بعد التوليد، وصف يقول صراحة إن المرساة الحالية تخص v1 فقط.
- `docs/REVIEW-2026-12-24-ar.md`: تحديث البند 4.1 ليشير إلى هذه الخطة.
- `AGENTS.md`: إضافة علاقة الملفات المتغيرة معًا (الإيصال v2 ↔ المولّد ↔ الاختبارات ↔ سجل الحالة).
- بعد إضافة الملفات والاختبارات: تشغيل سلسلة إعادة التوليد المعتادة (snapshot الحالة بعد اختبار كامل أخضر، أرقام الوثائق، سجل التصاريح، لوحة التبني، النتائج، passport-v2، تقرير المطابقة، مركز الثقة، ثم تحديث أرقام `STATUS.md` و`AGENTS.md` اليدوية إن لزم).

---

## 4. إعادة تثبيت golden receipt وأدلته دون كسر المرساة الحالية

### 4.1 ما يُجمَّد ولا يُمَس أبدًا (v1)

هذه الملفات مثبتة على السلسلة أو في بيان الإصدار، وأي تغيير بايت فيها يفشل خطة الحفاظ على المرساة:

| الملف | sha256 المجمّد |
|---|---|
| `examples/transfer/receipt-valid.json` | `dae650255187eb6b20962266a6afaa81801a5c521aea176db68f04266a282669` |
| `examples/transfer/receipt-invalid.json` | `99c5e6d8f452852a62788aca0abab6a84a3682822644b38eabf587c897ab650b` |
| `examples/transfer/verify-bundle.json` | `f1e169ca91130bab8c12b3e6357fccba6bbd24bd4cb2f833f35c034fe3e755f6` |
| `scripts/anchor-proof.json` | `2890357541ae4cc242e635b1e32c9afd056f55b58a6cdcfd2008beeba92b94c4` |
| `scripts/live-anchor-planned.json` | `6425b77ba72f20b06abd6fcec4769b61aa18d3869a8f77a0900f8e18e35ec85a` |
| `evidence/gate-3.6-november-mainnet-anchor-2026-11-17.json` | `de9a17a08301c24bad146f2646ec049fd3c2e2d0d13ccd6b63900f1ce4bd6961` |
| `docs/rc-manifest-2026-09-19.json` | `1bd82476a40c70846019a7368aa10ee20d5f58c12ff50bc1656c864eeb163314` |

المرساة الحالية: `commitIntent` على `EvidenceRegistry` (V1) `0x86da416fd82a6281dbe5200c15ebf96f26df4974` على Core Mainnet، المعاملة `0x3a08cb31…` في الكتلة `40540450`، للمفتاح `intentId = receiptId = 0xd4ddd02204f55662ef7db62b7a720c7e8dbff8d92a1cc621df22cf1b5dc22627`. لا تُلمس هذه المعاملة ولا سجلاتها.

### 4.2 ملفات v2 الجديدة (تثبيت جديد مستقل)

- `examples/state-pinning-v2/receipt-valid.json`: إيصال v2 كامل بعلامة `CGEP/1:STATEPIN2`، `receiptId` جديد يُحسب آليًا (ليس `0xd4ddd022…`).
- `examples/state-pinning-v2/verify-bundle.json`: حزمة أدلة جديدة `evidenceRoot` يطابق الإيصال، بتثبيت تنفيذ `0x000…00bb / 123456` وتثبيت محاكاة `0xcccc… / 123450`، ودلتا حالة قانونية `CGEP/1:STATEDELTA`.
- `examples/state-pinning-v2/README.md`: يشرح القيم والفرق عن v1 ويقول إن الملفين مجمّدان (لا مولّد عشوائي).
- `docs/state-pinning-v2-migration.md` (أو قسم في `docs/STATE-PINNING-V2.md`): جدول ربط `0xd4ddd022…` (v1، مرساة نوفمبر، يبقى صالحًا) → `receiptId` v2 الجديد (التزام منفصل، **ليس بديلًا** ولا إبطالًا للمرساة القديمة).

### 4.3 خطوات المرساة الجديدة (تتطلب موافقة المالك صراحة)

1. دمج PR1–PR3 (القاعدة + المرجع v2 + الوثائق) بينما حالة v2 في `STATUS.md` هي `UNANCHORED / Anchor NOT_RUN`.
2. rehearsal على testnet بنفس إجراءات نوفمبر: `node scripts/compute-commitment.mjs --receipt examples/state-pinning-v2/receipt-valid.json --out <new-planned-file>` — ممنوع الكتابة فوق `scripts/live-anchor-planned.json` (السكربت يرفض ذلك أصلًا).
3. بعد موافقة المالك: `commitIntent` جديد على نفس `EvidenceRegistry` V1 (السجل V1 immutable وسجل V2 بلا مساعد توقيع داخل الشجرة، لذلك نتبع سابقة نوفمبر على V1)، ثم `anchorProof` جديد كما في نوفمبر.
4. توثيق الدليل في ملف جديد `evidence/state-pinning-v2-anchor-<UTC>.json` (لا يُعدَّل ملف نوفمبر): المعاملة، الكتلة، الحالة، حدث `IntentCommitted`، قراءات RPC المتقاطعة، و`: raw` للـ commitIntent.
5. إضافة صفوف جديدة في `docs/STATUS.md` بجانب صفوف نوفمبر (لا استبدال): «v2 anchor tx … · intentId = v2 receiptId … · v1 anchor يبقى نافذًا بمعاملته الخاصة».
6. تشغيل أداة فحص المرساة على ملف الإيصال v2: `scripts/verify-anchor.sh` تقبل مسار الإيصال كوسيط رابع (`RECEIPT_FILE`)، ويمكن التحقق من v2 بالمنادى نفسه دون تعديل السكربت؛ تُضاف تعليمات الاختبار في `docs/STATE-PINNING-V2.md`.
7. بعد نجاح المرساة: تحديث حالة v2 من `UNANCHORED` إلى `ANCHORED` في `STATUS.md` وملف الأدلة، مع بقاء v1 كما هو.

**قاعدة ذهبية:** الإيصال v1 لا تُعاد تثبيته بإعادة كتابته. «إعادة التثبيت» تعني إنشاء إيصال v2 متسق وأدلته، ثم (اختياريًا وبموافقة المالك) إرساء التزام جديد للمفتاح الجديد، مع الاحتفاظ بالمرساة القديمة شاهدًا تاريخيًا صالحًا.

---

## 5. خطة التنفيذ المرحلية (PR-sized)

### PR1 — قواعد المدقق v2 (opt-in فقط)
- الملفات: `packages/verifier/index.js`، `packages/evidence/index.js`، `test/anchor/state-pinning-v2.test.js` (الحالات 1–11 ما عدا المرجع v2 الحقيقي إن لم يكن جاهزًا).
- معيار القبول: كل الاختبارات القائمة تمر بلا تغيير؛ الإيصال v1 المرجعي ما زال `VERIFIED`؛ إيصالات v2 ترفض كل حالات التحريف.
- التراجع: إزالة الحقل من الإيصال يعيد السلوك القديم؛ لا هجرة بيانات.

### PR2 — المرجع v2 والأدلة واختبارات الحماية
- الملفات: `scripts/build-state-pinning-v2-golden.mjs`، `examples/state-pinning-v2/*`، `test/ci/golden-v1-anchor-immutability.test.js`، تحديث `test/ci/deterministic-receipts.test.js`.
- معيار القبول: المولّد يعطي نفس البايتات في تشغيلين؛ الإيصال v2 الجديد `VERIFIED` مع `STATE_PINNING PASS` و`STATE_DELTA_CANONICAL PASS`؛ sha256 الملفات المجمّدة في 4.1 مطابقة؛ الإيصال v1 ما زال `VERIFIED`.
- التراجع: الملفات جديدة بالكامل؛ حذفها يعيد الحالة.

### PR3 — الوثائق والتوليد
- الملفات: `spec/verification-levels.md`، `docs/STATE-PINNING-V2.md`، `docs/REVIEW-2026-12-24-ar.md`، `docs/STATUS.md` (حالة `UNANCHORED`)، `AGENTS.md`، ثم سلسلة إعادة التوليد الكاملة.
- معيار القبول: snapshot وبيانات الوثائق ومركز الثقة كلها متسقة؛ `STATUS.md` يفرّق بوضوح بين v1 المثبت وv2 غير المثبت.

### PR4 — ترحيل المصدرين إلى v2 افتراضيًا (منفّذة لمسار `guard.verify`)
- الملفات: `packages/sdk/guard.js`، `templates/integration/*`، العروض التي تستدعي `guard.verify`، اختباراتها.
- العمل: طلب `simulation` صريح في `guard.verify` ومصدر الإيصالات المشتقة، إصدار علامة v2، تحديث القوالب/العروض لتقديم محاكاة حقيقية، ثم إعلان المسار القديم للإصدار فقط (deprecated).
- معيار القبول: لا إيصال مشتق بلا علامة v2؛ كل العروض والقوالب تمر بمحاكاة صريحة؛ اختبارات v1 التاريخية تبقى خضراء.
- التراجع: إرجاع شرط `simulation` إلى اختياري وإسقاط العلامة يعيد السلوك السابق.

### PR5 — إرساء v2 (بوابة المالك)
- لا دمج كود قبل موافقة المالك على الصرف/المعاملة. الملفات: `evidence/state-pinning-v2-anchor-<UTC>.json`، صفوف جديدة في `docs/STATUS.md`، `docs/STATE-PINNING-V2.md` (خطوات الفحص). لا تعديل على أي ملف من جدول 4.1.

---

## 6. المخاطر والتخفيف

| الخطر | التخفيف |
|---|---|
| إيصالات v2 تُفحص بلا أثر فتصبح `UNVERIFIED` | موثق كسلوك مقصود (R3)؛ الأثر يُمرَّر دائمًا في المسارات التي تصدر v2؛ اختبار الحالة 5 يثبت ذلك |
| كسر عملاء يتحققون من الإيصال القديم | v2 opt-in؛ فرع v1 حرفيًا كما هو؛ اختبار الحالة 9 واختبار جمود المرساة |
| تغيّر نصوص `STATE_PINNING` في مخرجات محفوظة (`examples/live/output`، `docs/mcprush/tool-reference.md`، `examples/pilot/proof-artifact-1.json`) | هذه الإيصالات v1 ولا تحمل العلامة، فلا يتغير ناتجها؛ لا تعِد توليدها إلا إذا تغير مصدرها فعلًا |
| خلط بين «إعادة التثبيت» و«إعادة الإرساء» | تسمية صريحة في الوثائق: v2 التزام جديد؛ v1 يبقى؛ الإرساء الجديد tx منفصل بموافقة المالك |
| تعديل `docs/rc-manifest-2026-09-19.json` بالخطأ عبر مشغّل البيان | البيان وثيقة مؤرخة؛ لا يُشغَّل `build-rc-manifest.mjs` على مساره القديم؛ اختبار الجمود يحمي بصمته |
| نسيان تحديث أرقام `STATUS.md`/`AGENTS.md` اليدوية | خطوة صريحة في PR3 مع تشغيل اختبارات `status-truth` و`agents-numbers` |

---

## 7. تعريف الإنجاز (لكل مرحلة)

- القاعدة الجديدة مغطاة باختباراتها الإيجابية والسلبية، وأي تحريف في الربط أو تساوٍ بين المحاكاة والتنفيذ يُنتج `INVALID` برمز واضح.
- الإيصال المرجعي v1 وملفات مرساته لم تتغير بايتًا، ويحرسها اختبار.
- الإيصال المرجعي v2 وأدلته مولّدة حتميًا، و`receiptId` الجديد مثبت في `verify-bundle.json` وفي الوثائق.
- لا `VERIFIED` لإيصال v2 بلا أثر يطابق الكتلة، ولا `PASS` لتثبيت حالة تكون فيه المحاكاة مساوية للتنفيذ.
- حالة الإرساء في `STATUS.md` صادقة: `UNANCHORED` قبل معاملة جديدة، و`ANCHORED` فقط بعد وجود معاملة موثقة في ملف أدلة منفصل.
- السلسلة الكاملة للتوليد والبوابات خضراء قبل الدمج.
