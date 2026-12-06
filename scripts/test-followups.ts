/**
 * Tests for «متابعات اليوم» (lib/crm/followups.ts + lib/crm/follow-ops.ts) on made-up data in memory — nothing
 * touches Firestore. The in-memory transaction behaves like Firestore's: reads must come before writes, writes are
 * applied only if the whole function succeeds, and transactions run one at a time.
 *
 *   npx tsx scripts/test-followups.ts
 */
import assert from "node:assert/strict";
import { buildFollowups, type FollowItem } from "@/lib/crm/followups";
import { createRequestFromInterest, FollowError, recordOutcome, type Runner, type TxLike } from "@/lib/crm/follow-ops";
import type { CrmData } from "@/lib/crm/logic";
import { addDays, today } from "@/lib/crm/util";

type Doc = Record<string, unknown>;
const T = today(), Y = addDays(-1), TM = addDays(1), ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString();
const clone = <X>(x: X): X => JSON.parse(JSON.stringify(x));

/* ---------------- in-memory database ---------------- */
const db: Record<string, Record<string, Doc>> = { clients: {}, requests: {}, proposals: {}, viewings: {}, tasks: {}, properties: {} };
const put = (col: string, id: string, data: Doc) => { db[col][id] = { ...clone(data), id }; };
let lock: Promise<unknown> = Promise.resolve();
function makeRunner(opts: { failCommit?: boolean } = {}): Runner {
  return (fn) => {
    const job = lock.then(async () => {
      const writes: [string, string, Doc, "set" | "update"][] = [];
      const tx: TxLike = {
        get: async (col, id) => { if (writes.length) throw new Error("read after write"); return db[col][id] ? clone(db[col][id]) : null; },
        set: (col, id, data) => { writes.push([col, id, clone(data as Doc), "set"]); },
        update: (col, id, data) => { if (!db[col][id]) throw new Error("update of missing " + col + "/" + id); writes.push([col, id, clone(data as Doc), "update"]); },
      };
      const out = await fn(tx);
      if (opts.failCommit) throw new Error("network: commit failed");
      for (const [col, id, data, mode] of writes) db[col][id] = mode === "set" ? { ...data, id } : { ...db[col][id], ...data };
      return out;
    });
    lock = job.catch(() => {});
    return job;
  };
}
const run = makeRunner();
const list = (col: string) => Object.values(db[col]) as never[];
/** What the app sees after the database changed (the snapshot listeners), as `uid`. */
function data(uid: string, isMgr = false): CrmData {
  return {
    proposals: list("proposals"), viewings: list("viewings"), clients: list("clients"), props: list("properties"), requests: list("requests"),
    tasks: list("tasks"), staff: [{ id: "u1", name: "سعد", role: "sales", active: true }, { id: "u2", name: "فهد", role: "sales", active: true }, { id: "m", name: "المدير", role: "admin", active: true }],
    goals: [], att: {}, hr: [], payroll: [], uid, isMgr, isAdmin: uid === "m", viewAs: null, perms: {},
  } as unknown as CrmData;
}
const board = (uid: string, isMgr = false, until = T) => buildFollowups(data(uid, isMgr), { today: T, until });
const item = (b: ReturnType<typeof board>, key: string) => { const i = b.items.find((x) => x.key === key); assert.ok(i, "missing card " + key); return i as FollowItem; };
const client = (id: string) => db.clients[id] as Doc & { log: { type: string; text: string }[]; interests: Doc[] };

/* ---------------- sample data ---------------- */
const cl = (id: string, assignee: string, extra: Doc = {}) => put("clients", id, { name: "عميل " + id, phone: "05000000" + id.slice(1).padStart(2, "0"), assignee, status: "نشط", temp: null, nextCall: null, visitAt: null, notes: null, log: [], interests: [], createdAt: ago(30), updatedAt: ago(1), ...extra });
const rq = (id: string, clientId: string, assignee: string, status: string, ref: number) => put("requests", id, { clientId, assignee, status, ref, priority: "عادية", source: null, notes: null, propertyId: null, unit: null, price: null, commissionPct: 2.5, sent: [], createdAt: ago(20), updatedAt: ago(2) });
const pr = (id: string, requestId: string, clientId: string, propertyId: string, status: string, extra: Doc = {}) => put("proposals", id, { requestId, clientId, propertyId, status, sentAt: ago(5), by: "u1", assignee: "u1", history: [], updatedAt: ago(5), ...extra });
const it = (id: string, propertyId: string, followUp: string | null, extra: Doc = {}) => ({ id, propertyId, propertyTitle: propertyId === "P1" ? "فيلا الملقا" : "شقة النرجس", followUp, status: "متابعة", by: "u1", at: ago(4), history: [], ...extra });

put("properties", "P1", { title: "فيلا الملقا", type: "فيلا", district: "الملقا", price: 3000000, purpose: "شراء", status: "متاح", bedrooms: 5 });
put("properties", "P2", { title: "شقة النرجس", type: "شقة", district: "النرجس - شمال سلمان", price: 1200000, purpose: "شراء", status: "متاح", bedrooms: 3 });
// C1: an offer waiting (due today) + a viewing tomorrow on another property + a task linked to the offer + an unlinked task.
cl("C1", "u1", { nextCall: T });
rq("R1", "C1", "u1", "أرسلنا خيارات", 1);
pr("X1", "R1", "C1", "P1", "أُرسل", { followUp: T });
put("viewings", "V1", { requestId: "R1", clientId: "C1", propertyId: "P2", at: TM + "T17:00", status: "مجدولة", assignee: "u1", by: "u1", history: [], createdAt: ago(1), updatedAt: ago(1) });
put("tasks", "T1", { title: "اتصل عليه عن الفيلا", assignee: "u1", due: T, done: false, clientId: "C1", propertyId: "P1", linkKind: "offer", linkId: "X1", createdBy: "m", createdAt: ago(1), updatedAt: ago(1) });
put("tasks", "T2", { title: "مهمة عامة لنفس العميل", assignee: "u1", due: T, done: false, clientId: "C1", propertyId: "P1", createdBy: "m", createdAt: ago(1), updatedAt: ago(1) });
// C2: interest overdue + interest with no date (needs a next step).
cl("C2", "u1", { interests: [it("I1", "P1", Y), it("I2", "P2", null)] });
// C3: interest due today, no request (alternative → new request).
cl("C3", "u1", { purpose: "شراء", interests: [it("I3", "P2", T), it("I3b", "P1", addDays(5), { status: "ممتاز" })] });
// C4: request in negotiation with nothing coming.
cl("C4", "u1"); rq("R4", "C4", "u1", "تفاوض", 4);
// C5: another employee's client.
cl("C5", "u2", { nextCall: T }); rq("R5", "C5", "u2", "أرسلنا خيارات", 5); pr("X5", "R5", "C5", "P1", "بانتظار الرد", { assignee: "u2" });
// C6: same phone as C1 (old data) with its own interest due today — must not be merged with C1.
cl("C6", "u1", { phone: (db.clients.C1 as Doc).phone, interests: [it("I6", "P1", T)] });
// C7: request whose other offer was unsuitable — this one unsuitable too → back to «جاري البحث».
cl("C7", "u1", { nextCall: T }); rq("R7", "C7", "u1", "أرسلنا خيارات", 7);
pr("X7", "R7", "C7", "P2", "أُرسل"); pr("X7b", "R7", "C7", "P1", "غير مناسب");
// C8: interest due today and an open request already (alternative → the existing request).
cl("C8", "u1", { interests: [it("I8", "P1", T)] }); rq("R8", "C8", "u1", "جاري البحث", 8);
// C9: client holding a deposit (closing must be refused).
cl("C9", "u1", { nextCall: T }); rq("R9", "C9", "u1", "عربون", 9);

const results: [string, string][] = [];
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); results.push(["✅", name]); } catch (e) { results.push(["❌", name + " — " + (e as Error).message]); }
}

(async () => {
  await test("الإجراء المكرر يظهر مرة وحدة (مهمة مربوطة بالعرض + العرض)", () => {
    const b = board("u1");
    const keys = b.items.map((i) => i.key);
    assert.equal(new Set(keys).size, keys.length, "duplicate keys");
    assert.equal(keys.filter((k) => k === "offer:X1").length, 1);
    assert.ok(b.foldedTasks.has("T1"), "linked task folded into the card");
    assert.deepEqual(item(b, "offer:X1").tasks.map((t) => t.id), ["T1"]);
    assert.ok(!b.foldedTasks.has("T2"), "unlinked task stays in the task list (no merge by client/property)");
  });
  await test("إجراءين مختلفين لنفس العميل يظهرون (رأيه في العرض + تأكيد المعاينة)", () => {
    const b = board("u1");
    const c1 = b.items.filter((i) => i.clientId === "C1").map((i) => i.key).sort();
    assert.deepEqual(c1, ["offer:X1", "viewConfirm:V1"]);
  });
  await test("نفس رقم الجوال لعميلين ما يدمج إجراءاتهم", () => {
    const b = board("u1");
    item(b, "interest:C6:I6");
    item(b, "offer:X1");
  });
  await test("الترتيب: المتأخر أولاً ثم اليوم", () => {
    const b = board("u1");
    assert.equal(b.items[0].key, "interest:C2:I1");
    assert.ok(b.items.every((x, i, a) => i === 0 || Number(a[i - 1].overdue) >= Number(x.overdue)));
  });
  await test("«تحتاج تحديد الخطوة التالية»: طلب تفاوض بدون موعد + اهتمام بدون موعد", () => {
    const keys = board("u1").needNext.map((n) => n.key);
    assert.ok(keys.includes("request:R4"), "R4");
    assert.ok(keys.includes("interest:C2:I2"), "I2");
    assert.ok(!keys.includes("request:R1"), "R1 has actions");
  });
  await test("صلاحيات العرض: الموظف يشوف عملاءه فقط، المدير يشوف الكل", () => {
    assert.ok(!board("u1").items.some((i) => i.clientId === "C5"), "u1 must not see C5");
    assert.ok(board("u2").items.every((i) => i.clientId === "C5"), "u2 sees only C5");
    assert.ok(board("m", true).items.some((i) => i.clientId === "C5") && board("m", true).items.some((i) => i.clientId === "C1"), "manager sees all");
  });

  await test("حجز المعاينة («ناسبه العقار») ينحفظ مع العرض والعميل والمهمة سوا", async () => {
    const i = item(board("u1"), "offer:X1");
    const res = await recordOutcome(run, data("u1"), i, { kind: "book", at: addDays(3) + "T10:30", note: "مع زوجته" }, "op-book");
    assert.equal(res, "ok");
    const v = db.viewings["fv_op-book"] as Doc;
    assert.equal(v.status, "مجدولة"); assert.equal(v.requestId, "R1"); assert.equal(v.propertyId, "P1");
    assert.equal((db.proposals.X1 as Doc).status, "مهتم");
    assert.equal(client("C1").visitAt, addDays(3) + "T10:30");
    assert.equal(client("C1").nextCall, addDays(2), "call the day before the visit");
    assert.equal((db.tasks.T1 as Doc).done, true, "linked task closed");
    const b = board("u1", false, addDays(30));
    assert.ok(!b.items.some((x) => x.key === "offer:X1"), "offer card gone");
    item(b, "viewConfirm:fv_op-book");
  });
  await test("النقر مرتين (نفس الحفظ مرتين بالتوازي) ما يكرر الموعد", async () => {
    const i = item(board("u1"), "interest:C6:I6");
    const [a, b] = await Promise.all([
      recordOutcome(run, data("u1"), i, { kind: "book", at: TM + "T18:00" }, "op-dbl"),
      recordOutcome(run, data("u1"), i, { kind: "book", at: TM + "T18:00" }, "op-dbl"),
    ]);
    assert.deepEqual([a, b].sort(), ["dup", "ok"]);
    assert.equal(list("viewings").filter((v: Doc) => v.clientId === "C6").length, 1);
    assert.equal(client("C6").log.filter((l) => l.type === "حدد موعد زيارة").length, 1);
  });
  await test("فشل الحفظ: ما يتغيّر شي، وإعادة المحاولة تحفظ مرة وحدة", async () => {
    const before = JSON.stringify(db);
    const i = item(board("u1"), "interest:C2:I1");
    await assert.rejects(recordOutcome(makeRunner({ failCommit: true }), data("u1"), i, { kind: "noAnswer", next: TM }, "op-fail"));
    assert.equal(JSON.stringify(db), before, "nothing written");
    assert.equal(await recordOutcome(run, data("u1"), i, { kind: "noAnswer", next: TM }, "op-fail"), "ok");
    assert.equal(await recordOutcome(run, data("u1"), i, { kind: "noAnswer", next: TM }, "op-fail"), "dup");
    const x = client("C2").interests.find((k) => k.id === "I1") as Doc;
    assert.equal(x.followUp, TM);
    assert.equal(client("C2").log.filter((l) => l.type === "ما رد").length, 1);
  });
  await test("«أجّل الشراء» يحفظ التأجيل وموعد الرجوع", async () => {
    const i = item(board("m", true), "offer:X5");
    const until = addDays(45);
    await recordOutcome(run, data("m", true), i, { kind: "defer", until, note: "ينتظر بيع بيته" }, "op-defer");
    assert.equal((db.proposals.X5 as Doc).followUp, until);
    assert.equal(client("C5").nextCall, until);
    assert.equal(client("C5").log[0].type, "أجّل الشراء");
    assert.ok(!board("m", true).items.some((x) => x.key === "offer:X5"), "not due today any more");
    item(board("m", true, until), "offer:X5");
  });
  await test("«ما ناسبه» على عرض: غير مناسب، وكل العروض ما ناسبت → جاري البحث", async () => {
    const i = item(board("u1"), "offer:X7");
    await recordOutcome(run, data("u1"), i, { kind: "alt", reason: "يبي أقرب للمدارس" }, "op-alt");
    assert.equal((db.proposals.X7 as Doc).status, "غير مناسب");
    assert.equal((db.requests.R7 as Doc).status, "جاري البحث");
    assert.equal(list("requests").filter((r: Doc) => r.clientId === "C7").length, 1, "no new request");
  });
  await test("«ما ناسبه» على اهتمام وعنده طلب قائم: يستخدم الطلب القائم", async () => {
    const i = item(board("u1"), "interest:C8:I8");
    await recordOutcome(run, data("u1"), i, { kind: "alt", reason: "السعر" }, "op-alt8");
    const p = db.proposals["fa_op-alt8"] as Doc;
    assert.equal(p.requestId, "R8"); assert.equal(p.status, "غير مناسب");
    const x = client("C8").interests.find((k) => k.id === "I8") as Doc;
    assert.equal(x.status, "غير مهتم"); assert.equal(x.requestId, "R8");
    assert.equal(list("requests").filter((r: Doc) => r.clientId === "C8").length, 1, "no second request");
  });
  await test("تحويل الاهتمام إلى طلب مع حفظ مرجعه (ومرتين ما يفتح طلبين)", async () => {
    const draft = { purpose: "شراء", propTypes: ["شقة"], zones: ["شمال الرياض"], districts: "النرجس - شمال سلمان", budget: 1300000, assignee: "u1", priority: "عادية" };
    const a = await createRequestFromInterest(run, data("u1"), { clientId: "C3", interestId: "I3", reason: "يبي أوسع", draft, opId: "op-req" });
    const b = await createRequestFromInterest(run, data("u1"), { clientId: "C3", interestId: "I3", reason: "يبي أوسع", draft, opId: "op-req2" });
    assert.equal(a.saved, "ok"); assert.equal(b.saved, "dup"); assert.equal(a.id, b.id);
    const r = db.requests[a.id] as Doc;
    assert.equal(r.fromInterestId, "I3"); assert.equal(r.status, "جديد"); assert.equal(r.budget, 1300000);
    assert.equal(list("requests").filter((x: Doc) => x.clientId === "C3").length, 1);
    const x = client("C3").interests.find((k) => k.id === "I3") as Doc;
    assert.equal(x.status, "حُوّل لطلب"); assert.equal(x.requestId, a.id);
    assert.equal((db.proposals[a.id + "_p"] as Doc).status, "غير مناسب");
    assert.equal((db.proposals[a.id + "_I3b"] as Doc).status, "مهتم", "other open interest moved into the request");
  });
  await test("«لم يعد يبحث» يسكّر الاهتمامات مع السبب", async () => {
    const i = item(board("u1", false, addDays(30)), "interest:C2:I1");
    await recordOutcome(run, data("u1"), i, { kind: "stop", reason: "اشترى من غيرنا" }, "op-stop");
    assert.equal(client("C2").status, "غير مهتم");
    assert.ok(client("C2").interests.every((k) => k.status === "غير مهتم"));
    assert.match(client("C2").log[0].text, /اشترى من غيرنا/);
  });
  await test("«لم يعد يبحث» مرفوض لعميل عنده عربون، وما يتغيّر شي", async () => {
    const before = JSON.stringify(db);
    const i = item(board("u1"), "request:R9");
    await assert.rejects(recordOutcome(run, data("u1"), i, { kind: "stop", reason: "x" }, "op-stop9"), FollowError);
    assert.equal(JSON.stringify(db), before);
  });
  await test("موعد معاينة بتاريخ فات مرفوض قبل الحفظ", async () => {
    const j = { ...item(board("m", true, addDays(60)), "offer:X5") };
    await assert.rejects(recordOutcome(run, data("m", true), j, { kind: "book", at: Y + "T10:00" }, "op-past"), FollowError);
  });

  for (const [s, n] of results) console.log(s, n);
  const bad = results.filter(([s]) => s === "❌").length;
  console.log(bad ? bad + " فشل" : "كل الاختبارات نجحت (" + results.length + ")");
  process.exit(bad ? 1 : 0);
})();
