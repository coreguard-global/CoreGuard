# CG-ZK/1 — Research Brief · December 2026
# CG-ZK/1 — موجز بحثي · ديسمبر ٢٠٢٦

> **Read this first / اقرأ هذا أولًا**: CG-ZK/1 is a **research protocol**. The proof envelope and commitment binding are implemented and tested. A scoped, self-reviewed PSL policy circuit (`SIGMA_PSL_MODP14`) exists for `PRIVATE_SPENDING_LIMITS` only; there is no backend for the other two families and no independent review, and L4 is **RESEARCH · NOT CLAIMABLE** with `zkClaim: NONE`. Anything stronger than that is not ours to say.
>
> **CG-ZK/1 بروتوكول بحثي**. المُنفَّذ والمُختبَر حتى الآن هو **مغلّف الإثبات وربط الالتزامات**، وتوجد دائرة سياسة PSL محدودة ومُراجَعة داخليًا (`SIGMA_PSL_MODP14`) لعائلة `PRIVATE_SPENDING_LIMITS` فقط؛ لا توجد دائرة للعائلتين الأخريين ولا مراجعة مستقلة، والمستوى L4 حالته **بحث · غير قابل للادعاء** مع `zkClaim: NONE`. أي كلام أقوى من كده مش بتاعنا نقوله.

---

## 1. The one-sentence thesis / الفكرة في سطر

**EN** — Every privacy system on the market can prove a computation. Almost none can prove that a specific, already-verified execution stayed inside a specific authorization — and can do it without being shown the numbers.

**AR** — كل أنظمة الخصوصية في السوق تقدر تثبت إن عملية حسابية حصلت. لكن محدش تقريبًا يقدر يثبت إن **تنفيذًا بعينه تم التحقق منه بالفعل** التزم **بتفويض بعينه** — بدون ما تشوف الأرقام.

---

## 2. Why binding, not proving, is the hard part / ليه الربط هو الجزء الصعب

A proof that is valid but not bound to *this* receipt, *this* policy version, *this* chain domain and *this* circuit generation is useless — and it is the failure mode that actually happens in production integrations.

**EN** — CG-ZK/1 makes the binding layer a first-class, tested object: six domain fields, three tagged digests, ten refusal paths, and a gate whose strongest possible answer today is `NOT_PROVEN`.

**AR** — CG-ZK/1 بيحوّل طبقة الربط لكائن مُختبَر من الدرجة الأولى: ستة حقول نطاق، ثلاثة digests موسومة، عشرة مسارات رفض، وبوابة أقوى إجابة ممكنة منها النهاردة هي `NOT_PROVEN`.

| Refusal / الرفض | Trigger / السبب |
|---|---|
| `ENVELOPE_INVALID` | one byte edited after sealing / تعديل بايت واحد بعد الختم |
| `COMMITMENT_MISMATCH` | envelope belongs to another receipt / المغلف يخص إيصالًا آخر |
| `POLICY_MISMATCH` | policy version changed / نسخة السياسة تغيّرت |
| `DOMAIN_MISMATCH` | Stellar proof presented on EVM or Core DAO / إثبات Stellar يُقدَّم على EVM أو Core DAO |
| `CIRCUIT_VERSION_MISMATCH` | different circuit/key generation / جيل دائرة أو مفتاح مختلف |
| `PUBLIC_INPUTS_LEAK` | a witness value put in public inputs / قيمة خاصة في المدخلات العامة |

---

## 3. What exists today / الموجود فعلًا اليوم

| Element | Status | Evidence |
|---|---|---|
| Protocol specification (8 documents) | **SPECIFIED** | `spec/CG-ZK-1.md` + children |
| Proof envelope (canonical + digested) | **IMPLEMENTED** | `packages/zk-privacy/index.mjs` |
| Commitment / policy / domain binding | **IMPLEMENTED** | `verifyEnvelope` |
| Negative controls + leakage tests | **TESTED** | `test/zk/` |
| Offline demonstration | **RUNNABLE** | `npm run zk:envelope` |
| Real ZK circuit | **PARTIAL** — PSL policy circuit for `PRIVATE_SPENDING_LIMITS` only; self-reviewed; other two families **NOT IMPLEMENTED** | `packages/zk-privacy/psl-policy-circuit.mjs` |
| Real prover | **PARTIAL** — PSL prover only; other families **NOT IMPLEMENTED** | `packages/zk-privacy/psl-policy-circuit.mjs` |
| Real verifier | **PARTIAL** — PSL verifier only; other families **NOT IMPLEMENTED** | `packages/zk-privacy/psl-policy-circuit.mjs` |
| Benchmarks | **PARTIAL** — PSL measured and judged `REJECT` (proof size and verifier time over pre-registered thresholds); unbuilt systems **NOT_MEASURED** | `research/zk/psl-policy-measurements.json` |
| L4 claim | **RESEARCH · NOT CLAIMABLE** | `scripts/ladder/verification-levels.mjs` |

---

## 4. The three families, in plain language / العائلات الثلاثة بالكلام العادي

| Family | The question a buyer actually asks |
|---|---|
| **PEV** — Private Execution Verification | "Did what happened match what I authorized?" |
| **PSL** — Private Spending Limits | "Did the agent stay inside the limit, without showing me the amount?" |
| **PAA** — Private Agent Authorization | "Was this agent really allowed to act on my behalf?" |

**AR** — "هل اللي حصل مطابق للي أنا فوّضت بيه؟" · "هل الوكيل التزم بالحد بدون ما توريني المبلغ؟" · "هل الوكيل فعلًا كان مخوّل يتصرف باسمي؟"

---

## 5. The distinction we refuse to blur / التمييز اللي مش بنخلط فيه

| Property | Question | Delivered today by |
|---|---|---|
| **Privacy** | who may learn which fact? | disclosure policy + public-input hygiene (envelope level) |
| **Confidentiality** | is the data secret at rest and in transit? | storage/transport controls, outside this protocol |
| **Zero knowledge** | is the claim proven without the witness? | scoped PSL backend only (`PRIVATE_SPENDING_LIMITS`, self-reviewed); no zero-knowledge claim for this build (`zkClaim: NONE`); other families have no backend |

**EN** — A predicate without a reviewed proof backend for its family is an assertion by the data holder, and this protocol says so out loud. That sentence is why a security reviewer will trust the rest of the document.

**AR** — جملة "الشرط محقّق" بدون backend إثبات هي **ادعاء من حائز البيانات**، والبروتوكول بيقول كده صراحة. الجملة دي هي اللي بتخلي المراجع الأمني يثق في باقي الورقة.

---

## 6. Cross-chain posture / الوضع عبر الشبكات

An envelope is valid for exactly one domain: `chainId`, `networkDomain`, `protocolVersion`, `policyHash`, `receiptCommitment`, `circuitVersion`. Stellar/Soroban, EVM/Ethereum and Core DAO are **reserved domains with declared adapter contracts** — no adapter exists, nothing was anchored, and no on-chain verification happened.

**AR** — كل مغلف صالح لنطاق واحد فقط. الثلاث شبكات عندها **نطاقات محفوظة وعقود adapter معلنة**، لكن مفيش adapter منفّذ، ولا شيء تم تثبيته على الشبكة.

---

## 7. What Full Private cannot hide / اللي "الخصوصية الكاملة" مش قادرة تخفيه

Settlement facts the ledger publishes; the existence of a transaction; anything the circuit does not encode. A vendor promising "fully private settlement" is selling you a defect.

**AR** — بيانات التسوية اللي الشبكة بتنشرها، ووجود المعاملة نفسه، وأي خاصية مش مشفّرة داخل الدائرة. أي حد بيوعدك بـ"تسوية خاصة بالكامل" بيبيعلك عيب.

---

## 8. The research programme / برنامج البحث

| Phase | Deliverable | Gate |
|---|---|---|
| P0 | prior art, threat model, leakage analysis | done (documents in `research/zk/`) |
| P1 | protocol specification | done (v0.1) |
| P2 | proof-system selection | **open** — needs our own benchmark |
| P3 | three family circuits | not started |
| P4 | privacy policy engine | specified, not built |
| P5 | independent verifier | not started |
| P6 | Stellar/Soroban + EVM adapters | contract only |
| P7 | recursive aggregation | research question |
| P8 | adversarial + leakage suite | envelope-level done; prover-level not started |

---

## 9. What we are asking for / إحنا بنطلب إيه

**EN** — Not funding, and not a logo. We are asking for **technical review by people who will try to break the binding layer and the threat model** — cryptographers on the circuit requirements, Soroban/EVM engineers on on-chain verification cost, enterprise security reviewers on the disclosure matrix. If the design survives that, the next step is a measured prototype; if it does not, you will have saved us a year.

**AR** — مش تمويل ولا لوجو. إحنا بنطلب **مراجعة تقنية من ناس هيحاولوا يكسرّوا طبقة الربط ونموذج التهديد** — متخصصو تشفير على متطلبات الدوائر، مهندسو Soroban/EVM على تكلفة التحقق على الشبكة، ومراجعو أمن مؤسسي على مصفوفة الإفصاح. لو التصميم نجح من المراجعة دي، الخطوة التالية نموذج أوّلي مقيس؛ ولو فشل، تكون وفّرت علينا سنة.

**Open questions we would rather hear answered than assume**: `DEC-ZK-007` (backend choice), `DEC-ZK-008` (trusted-setup policy), `DEC-ZK-012` (revocation without membership leakage), `DEC-ZK-006` (replay scope).

---

## 10. Boundaries / الحدود

No partnership, integration, pilot, audit, customer, revenue or funding outcome is claimed. No measurement is quoted. `VERIFIED ≠ SAFE`. L4 is **RESEARCH · NOT CLAIMABLE**, and this repository's claim registry caps it there until a circuit, a prover, a verifier, benchmarks and conformance evidence exist.

**AR** — لا شراكة ولا تكامل ولا تجربة ولا مراجعة ولا عميل ولا إيراد ولا تمويل مُدَّعى. لا رقم قياس مُقتبَس. `VERIFIED ≠ SAFE`. وL4 يبقى **بحث · غير قابل للادعاء** لحد ما توجد دائرة ومُولّد ومُتحقّق وقياسات وأدلة مطابقة.

---

**Reading order / ترتيب القراءة**: `spec/zk-terminology.md` → `spec/CG-ZK-1.md` → `spec/zk-proof-envelope-v0.1.md` → `spec/zk-threat-model-v0.1.md` → `research/zk/research-decisions.md` → `npm run zk:envelope`.

*CG-ZK/1 v0.1 — RESEARCH. Prove the truth. Reveal nothing unnecessary. Claim nothing unproven.*
