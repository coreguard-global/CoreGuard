# Vaultfire outreach and commercial path (draft)

**Status:** draft, not sent. No contact or exchange with Vaultfire has occurred.
No partnership, customer, revenue or endorsement is claimed.

**Date:** 2026-12-23.

## 1. Message to send (English draft)

Subject: VF-CG-02 privacy correction + proposed one-case joint verification test

Hello Vaultfire team,

Thank you for reviewing VF-CG-02. Your objection was correct: the first sample
derived its test keys, hidden invoice, blindings and proof nonces from fixed
labels in public source, so it did not demonstrate secrecy against a reader of
the repository.

We corrected it:

- the generator now creates keys, invoice, blindings and nonces from the CSPRNG
  at runtime; only public commitments, proof, signatures, grants and results
  are published;
- the root public key is in a separate public trust anchor file checked by the
  verifiers;
- a second independent verifier (Node/OpenSSL Ed25519) agrees with the Python
  stdlib verifier;
- the control set is now eleven negative cases plus malformed-input tests;
- the execution gate returns HOLD for UNKNOWN, failed verification and local
  approval reuse.

We do not claim a completed production privacy proof. External cryptographic
review is still pending, and we state the remaining gaps openly in the report.

We propose one bounded synthetic joint test, no secrets and no real data: we
share one public sample and its hashes, each side runs its own verifier, and we
compare results and document disagreements. Each side keeps its own IP and
there is no obligation for free development beyond this single test. If the
result is useful, we can discuss a separate paid evaluation or integration step.

The protocol, shared record format and term sheet are ready to share. Would you
be open to a short call to review the format and confirm scope?

Regards,
CoreGuard

## 2. Arabic summary of the message

نشكركم على مراجعة VF-CG-02. ملاحظتكم صحيحة: النسخة الأولى كانت تشتق المفاتيح
والبذور والـ blindings والـ nonces من قيم ثابتة في الكود المنشور، لذلك لم تكن
دليلًا على السرية أمام قارئ المستودع.

تم التصحيح: التوليد الآن من CSPRNG وقت التشغيل فقط، والمفاتيح السرية والفاتورة
والـ blindings والـ nonces لا تُكتب في أي ملف عام. أضفنا مرساة ثقة عامة منفصلة،
ومدققًا ثانيًا مستقلًا يستخدم OpenSSL في توقيعات Ed25519 ويتفق مع مدقق Python،
وأصبحت الاختبارات السلبية أحد عشر اختبارًا مع اختبارات مدخلات مشوهة، وبوابة تنفيذ
ترفض UNKNOWN وإعادة الاستخدام المحلي.

لا ندّعي أن الخصوصية الإنتاجية أُثبتت بالكامل؛ المراجعة التشفيرية الخارجية لم
تحدث بعد، والحدود المتبقية موثقة بوضوح. نقترح اختبارًا مشتركًا اصطناعيًا واحدًا
محدود النطاق: نشارك عينة عامة وهاشاتها، وكل طرف يشغّل مدققه المستقل، ثم نقارن
النتائج ونوثق ما نجح وما لم ينجح، دون تبادل أسرار أو بيانات حقيقية. كل طرف يحتفظ
بملكيته الفكرية، ولا يوجد التزام بتطوير مجاني إضافي بعد هذا الاختبار. وإن كانت
النتيجة مفيدة نفتح نقاشًا تجاريًا منفصلًا حول تقييم مدفوع أو تكامل محدود.

## 3. 30-minute call agenda

1. Confirm the one-case synthetic scope and no-secret rule (3 min).
2. Walk through the shared record format: grants, approval/execution statements,
   commitments, equality proof, trust anchor (7 min).
3. Vaultfire comments: missing fields, naming, acceptance conditions (8 min).
4. Who runs which verifier and how results are compared (5 min).
5. Ownership, no free development clause, timelines, stop condition (4 min).
6. Agree next step and written confirmation (3 min).

## 4. Discovery questions (after the joint test, not before)

- Where does Vaultfire record user consent and the agent action today?
- Which fields must be hidden from the verifier or from logs?
- What does Vaultfire need to accept a proof: hash binding, signature,
  independent verifier, audit trail, response time?
- What happens today when approval evidence is missing or ambiguous?
- Is there a client or partner with a real payment/agent action that could use
  an approval-to-execution check?
- Would a paid evaluation or bounded PoC fit an existing product or compliance
  process?

## 5. Commercial options after a successful joint test

| Option | Shape | Deliverable | Commercial terms |
|---|---|---|---|
| A. Verification readiness review | Fixed-scope review of Vaultfire's record format against VF-CG-02 | Written gap report and mapping | Paid evaluation, quote per order form |
| B. Bounded PoC | Two to four weeks, one workflow, synthetic then approved test data | Working verification path, joint report, HOLD tests | Fixed-fee PoC, separate written scope |
| C. SDK/API integration | Integration of independent verification and gate into Vaultfire's flow | Packaged verifier/gate integration | Paid integration agreement |
| D. Referral / introduction | Introduce CoreGuard to companies in Vaultfire's network | Introduction, no obligation | No fee unless separately agreed |
| E. Strategic partnership or investment | Separate discussion after evidence and need exist | Diligence and term negotiation | Separate terms, no promise now |

Pricing is not fixed in this draft; any paid work is quoted from the approved
CoreGuard commercial sheet and confirmed in a separate order form.

## 6. Gate criteria before commercial talks

- Joint test report exists with hashes and both sides' results.
- External cryptographic review is at least scoped if CoreGuard claims
  production readiness; until then materials say "synthetic fixture, external
  review not performed".
- No real customer data or funds were touched.
- Both sides confirmed the format and the remaining gaps in writing.

## 7. What must not be said

- Do not claim Vaultfire approved, endorsed, partnered or invested.
- Do not claim a live integration, customer, revenue or production security
  proof.
- Do not promise exclusivity, free unlimited engineering, equity or funding to
  Vaultfire or any third party.
- Do not say that `PRIVATE_EQUALITY_VERIFIED` means the payment is safe.
