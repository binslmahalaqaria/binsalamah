/** Department helpers (2026-12-08): npx tsx scripts/test-dept.ts */
import { dealOf, dealOfPurpose, dealsIn, deptOf, staffInView } from "../lib/crm/dept";

let bad = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log((ok ? "ok   " : "FAIL ") + name + (ok ? "" : " got " + JSON.stringify(got) + " want " + JSON.stringify(want)));
};

eq("record without deal is a sale", dealOf({}), "sale");
eq("record with null deal is a sale", dealOf({ deal: null }), "sale");
eq("rent record", dealOf({ deal: "rent" }), "rent");
eq("owner sees both", deptOf({ role: "admin" }), "both");
eq("owner with a stray dept still both", deptOf({ role: "admin", dept: "rent" }), "both");
eq("employee without dept = sale", deptOf({ role: "sales" }), "sale");
eq("rent manager", deptOf({ role: "manager", dept: "rent" }), "rent");
eq("old manager (no dept) = sale", deptOf({ role: "manager" }), "sale");
eq("both employee", deptOf({ role: "sales", dept: "both" }), "both");
eq("garbage dept = sale", deptOf({ role: "sales", dept: "x" as never }), "sale");
eq("deals in sale", dealsIn("sale"), ["sale"]);
eq("deals in both", dealsIn("both"), ["sale", "rent"]);
eq("sales employee not in a rent view", staffInView({ role: "sales", dept: "sale" }, ["rent"]), false);
eq("rent manager in a rent view", staffInView({ role: "manager", dept: "rent" }, ["rent"]), true);
eq("rent employee not in a sale view", staffInView({ role: "sales", dept: "rent" }, ["sale"]), false);
eq("both-employee in a rent view", staffInView({ role: "sales", dept: "both" }, ["rent"]), true);
eq("owner in any view", staffInView({ role: "admin" }, ["rent"]), true);

/* ---- the store's filter on a small company ---- */
import { scopeByDept, shownDeals } from "../lib/crm/dept";
import type { Staff } from "../lib/types";

const st = (id: string, role: Staff["role"], dept?: Staff["dept"]) => ({ id, name: id, email: id, role, dept, active: true, created_at: 0 }) as Staff;
const staff = [st("owner", "admin"), st("salesMgr", "manager"), st("salesEmp", "sales", "sale"), st("rentMgr", "manager", "rent"), st("rentEmp", "sales", "rent"), st("both", "sales", "both")];
const raw = {
  staff,
  clients: [{ id: "c1" }, { id: "c2", deal: "sale" }, { id: "c3", deal: "rent" }, { id: "c4", deal: "rent" }],
  props: [{ id: "p1" }, { id: "p2", deal: "rent" }],
  requests: [{ id: "r1" }, { id: "r2", deal: "rent" }],
  proposals: [{ id: "q1", deal: "rent" }, { id: "q2" }],
  viewings: [{ id: "v1" }, { id: "v2", deal: "rent" }],
  tasks: [{ id: "t1", assignee: "salesEmp" }, { id: "t2", assignee: "rentEmp" }, { id: "t3", assignee: null, createdBy: "rentMgr" }, { id: "t4", assignee: null, createdBy: null }, { id: "t5", assignee: "gone" }],
};
const ids = (a: { id?: string }[]) => a.map((x) => x.id);
const view = (s: Staff, v: "all" | "sale" | "rent" = "all") => scopeByDept(raw as never, shownDeals(deptOf(s), v));

const sales = view(staff[2]);
eq("sales employee: clients", ids(sales.clients as never), ["c1", "c2"]);
eq("sales employee: props/requests/proposals/viewings", [ids(sales.props as never), ids(sales.requests as never), ids(sales.proposals as never), ids(sales.viewings as never)], [["p1"], ["r1"], ["q2"], ["v1"]]);
eq("sales employee: staff has no rent person", ids(sales.staff as never), ["owner", "salesMgr", "salesEmp", "both"]);
eq("sales employee: tasks (rent ones hidden, unknown/unowned kept)", ids(sales.tasks as never), ["t1", "t4", "t5"]);

const rent = view(staff[4]);
eq("rent employee: clients", ids(rent.clients as never), ["c3", "c4"]);
eq("rent employee: props/requests/proposals/viewings", [ids(rent.props as never), ids(rent.requests as never), ids(rent.proposals as never), ids(rent.viewings as never)], [["p2"], ["r2"], ["q1"], ["v2"]]);
eq("rent employee: staff has no sales person", ids(rent.staff as never), ["owner", "rentMgr", "rentEmp", "both"]);
eq("rent employee: tasks", ids(rent.tasks as never), ["t2", "t3", "t4", "t5"]);
eq("rent manager sees what a rent employee sees", ids(view(staff[3]).clients as never), ["c3", "c4"]);
eq("old manager (no dept) sees sales only", ids(view(staff[1]).clients as never), ["c1", "c2"]);

const own = view(staff[0]);
eq("old record with purpose إيجار and no deal is rent", dealOf({ purpose: "إيجار" }), "rent");
eq("an explicit deal beats the purpose", dealOf({ deal: "sale", purpose: "إيجار" }), "sale");
eq("purpose شراء / بيع is sale", [dealOf({ purpose: "شراء" }), dealOf({ purpose: "بيع" })], ["sale", "sale"]);
eq("purpose → deal", [dealOfPurpose("إيجار"), dealOfPurpose("شراء"), dealOfPurpose(null)], ["rent", "sale", "sale"]);
eq("owner sees every client", ids(own.clients as never), ["c1", "c2", "c3", "c4"]);
eq("owner sees every staff member", own.staff.length, 6);
eq("owner narrowed to rent", ids(view(staff[0], "rent").clients as never), ["c3", "c4"]);
eq("owner narrowed to sale", ids(view(staff[0], "sale").clients as never), ["c1", "c2"]);
eq("both-employee sees everything by default", ids(view(staff[5]).clients as never), ["c1", "c2", "c3", "c4"]);
eq("a sales employee cannot widen with the switch", shownDeals("sale", "rent"), ["sale"]);

console.log(bad ? bad + " failed" : "all passed");
process.exit(bad ? 1 : 0);
