/** The Firestore transaction runner for lib/crm/follow-ops.ts (all of a result's writes commit together or not at all). */
import { doc, runTransaction } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { assertWritable } from "./preview";
import { enDigits } from "./util";
import type { Runner } from "./follow-ops";

// Same as `clean` in actions.ts: drops undefined, keeps English digits only.
const clean = <T extends object>(o: T) => JSON.parse(JSON.stringify(o), (_k, v) => (typeof v === "string" ? enDigits(v) : v)) as T;

export const fireRun: Runner = (fn) => {
  assertWritable();
  return runTransaction(db, (t) =>
    fn({
      get: async (col, id) => { const s = await t.get(doc(db, col, id)); return s.exists() ? { ...s.data(), id: s.id } : null; },
      set: (col, id, data) => { t.set(doc(db, col, id), clean(data)); },
      update: (col, id, data) => { t.update(doc(db, col, id), clean(data) as Record<string, unknown>); },
    }));
};
