/**
 * Departments (2026-12-08): the CRM is split into two departments — sales («بيع») and rental («إيجار»).
 * Only the owner (admin) sees both. Everyone else sees only the department(s) set on their staff record
 * (`staff.dept`); a manager is the manager of that department. Records carry `deal` ("sale" | "rent");
 * a record without it is a sale (everything that existed before rentals).
 * The store filters every shared collection with these helpers (lib/crm/store.tsx).
 */
import type { Staff } from "@/lib/types";

export type Deal = "sale" | "rent";
export type Dept = "sale" | "rent" | "both";

export const DEAL_LABEL: Record<Deal, string> = { sale: "بيع", rent: "إيجار" };
export const DEPT_LABEL: Record<Dept, string> = { sale: "بيع", rent: "إيجار", both: "بيع وإيجار" };

/** A staff member's department: the owner is always both; a missing value is sales. */
export const deptOf = (s: Pick<Staff, "role" | "dept"> | null | undefined): Dept =>
  s?.role === "admin" ? "both" : s?.dept === "rent" || s?.dept === "both" ? s.dept : "sale";

/** A record's deal: its `deal`; an older record without one follows its purpose («إيجار» = rent); otherwise a sale. */
export const dealOf = (x: { deal?: string | null; purpose?: string | null } | null | undefined): Deal =>
  x?.deal === "rent" || (!x?.deal && x?.purpose === "إيجار") ? "rent" : "sale";
/** The deal a request/property purpose belongs to (the form keeps the two in step, 2026-12-08). */
export const dealOfPurpose = (purpose: string | null | undefined): Deal => (purpose === "إيجار" ? "rent" : "sale");

/** The deals a department may see. */
export const dealsIn = (d: Dept): Deal[] => (d === "both" ? ["sale", "rent"] : [d]);

/** Does this staff member's department include any of the deals shown? */
export const staffInView = (s: Pick<Staff, "role" | "dept">, shown: Deal[]) => dealsIn(deptOf(s)).some((x) => shown.includes(x));

/**
 * The department filter the store applies (lib/crm/store.tsx), kept pure so it can be tested without Firebase.
 * `shown` = the deals on screen. Tasks follow their assignee (else their creator): kept when that person is in the
 * shown departments, or is unknown to the staff list.
 */
type Dealt = { deal?: string | null; purpose?: string | null };
export function scopeByDept<C extends Dealt, P extends Dealt, R extends Dealt, Q extends Dealt, V extends Dealt, T extends { assignee?: string | null; createdBy?: string | null }>(
  raw: { clients: C[]; props: P[]; requests: R[]; proposals: Q[]; viewings: V[]; tasks: T[]; staff: Staff[] },
  shown: Deal[]
) {
  const inShown = (x: Dealt) => shown.includes(dealOf(x));
  const staff = raw.staff.filter((s) => staffInView(s, shown));
  const all = new Set(raw.staff.map((s) => s.id));
  const ok = new Set(staff.map((s) => s.id));
  return {
    clients: raw.clients.filter(inShown),
    props: raw.props.filter(inShown),
    requests: raw.requests.filter(inShown),
    proposals: raw.proposals.filter(inShown),
    viewings: raw.viewings.filter(inShown),
    staff,
    tasks: raw.tasks.filter((t) => {
      const who = t.assignee || t.createdBy;
      return !who || ok.has(who) || !all.has(who);
    }),
  };
}

/** Which deals a user sees: their department, narrowed by the switch when they see both. */
export const shownDeals = (dept: Dept, view: "all" | Deal): Deal[] => (dept === "both" && view !== "all" ? [view] : dealsIn(dept));

/* The deal new records are created under (set by the store from the signed-in user's department / the switch). */
let currentDeal: Deal = "sale";
export const setCurrentDeal = (d: Deal) => {
  currentDeal = d;
};
export const getCurrentDeal = () => currentDeal;
/** Adds `deal` to a new record unless it already has one. */
export const withDeal = <T extends object>(o: T): T & { deal: Deal } => ({ deal: currentDeal, ...o }) as T & { deal: Deal };

/** Collections whose records belong to a department. */
export const DEAL_COLLECTIONS = ["clients", "requests", "properties", "proposals", "viewings"];
