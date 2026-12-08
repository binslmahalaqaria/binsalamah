"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useAuth } from "@/lib/auth-context";
import { listStaff, setStaffActive, setStaffName, setStaffRole, setStaffDept, createStaffAccount, sendResetLink, deleteStaffAccount } from "@/lib/staff-client";
import { redistributeFrom, restoreTo } from "@/lib/crm/redistribute";
import type { Staff, StaffRole } from "@/lib/types";

function Icon({ path, className }: { path: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "h-5 w-5"}
    >
      <path d={path} />
    </svg>
  );
}

const ICONS = {
  plus: "M12 5v14M5 12h14",
  lock: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm6-4V8a6 6 0 1 0-12 0v3m-1 0h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z",
  power: "M12 2v10M18.36 6.64a9 9 0 1 1-12.73 0",
  trash: "M4 7h16M10 11v6m4-6v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3",
  key: "M15.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM12 11v10m0-4h3m-3 2.5h2",
};

const inputClass =
  "rounded-lg border border-navy/15 bg-white px-3.5 py-2.5 text-sm text-navy outline-none transition-colors focus:border-gold";

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

export default function AdminStaffPage() {
  const t = useTranslations("AdminStaff");
  const tRole = useTranslations("StaffRole");
  const { user, staff: currentStaff } = useAuth();
  const isAdmin = currentStaff?.role === "admin";

  const [staffList, setStaffList] = useState<Staff[] | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<StaffRole>("sales");
  const [dept, setDept] = useState<"sale" | "rent" | "both">("sale");
  const [error, setError] = useState<string | null>(null);
  const [resetMsg, setResetMsg] = useState<{ id: string; text: string } | null>(null);
  /** Two clicks: the first asks to confirm, the second emails the reset link. */
  const [resetAsk, setResetAsk] = useState<string | null>(null);
  const [delAsk, setDelAsk] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function reload() {
    setStaffList(await listStaff());
  }

  useEffect(() => {
    reload();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!user) return;
    if (!name.trim() || !email.trim() || password.length < 6) {
      setError(t("formError"));
      return;
    }
    setSubmitting(true);
    try {
      await createStaffAccount({ name: name.trim(), email: email.trim(), password, role, dept: role === "admin" ? "both" : dept });
      setName("");
      setEmail("");
      setPassword("");
      setRole("sales");
      setDept("sale");
      setShowForm(false);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create staff account");
    } finally {
      setSubmitting(false);
    }
  }

  if (!isAdmin) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl bg-white px-6 py-16 text-center shadow-sm">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-navy/5 text-navy/40">
          <Icon path={ICONS.lock} className="h-6 w-6" />
        </div>
        <h2 className="font-heading font-bold text-navy">{t("restrictedTitle")}</h2>
        <p className="max-w-xs text-sm text-navy/50">{t("restrictedBody")}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="font-heading text-2xl font-bold text-navy">{t("title")}</h1>
        <button
          onClick={() => setShowForm((s) => !s)}
          className="flex items-center gap-2 rounded-full bg-gold px-4 py-2.5 text-sm font-medium text-navy transition-opacity hover:opacity-90"
        >
          <Icon path={ICONS.plus} className="h-4 w-4" />
          {t("newStaff")}
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="flex max-w-md flex-col gap-3 rounded-2xl bg-white p-6 shadow-sm"
        >
          <input
            className={inputClass}
            placeholder={t("formName")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className={inputClass}
            placeholder={t("formEmail")}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            className={inputClass}
            placeholder={t("formPassword")}
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <select
            className={inputClass}
            value={role}
            onChange={(e) => setRole(e.target.value as StaffRole)}
          >
            <option value="sales">{tRole("sales")}</option>
            <option value="manager">{tRole("manager")}</option>
            <option value="admin">{tRole("admin")}</option>
          </select>
          {role !== "admin" && (
            <select className={inputClass} value={dept} onChange={(e) => setDept(e.target.value as "sale" | "rent" | "both")} aria-label="القسم">
              <option value="sale">قسم البيع</option>
              <option value="rent">قسم الإيجار</option>
              <option value="both">البيع والإيجار</option>
            </select>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-full bg-gold px-4 py-2 text-sm font-medium text-navy transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {t("formCreate")}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-full border border-navy/20 px-4 py-2 text-sm font-medium text-navy transition-colors hover:bg-navy/5"
            >
              {t("cancel")}
            </button>
          </div>
        </form>
      )}

      {staffList === null && <p className="text-sm text-navy/50">{t("loading")}</p>}

      {staffList && (
        <div className="overflow-x-auto rounded-2xl bg-white shadow-sm">
          <table className="w-full min-w-[560px] text-start text-sm">
            <thead>
              <tr className="border-b border-navy/5 text-start text-xs font-medium uppercase tracking-wide text-navy/40">
                <th className="px-5 py-3 text-start font-medium">{t("colStaff")}</th>
                <th className="px-3 py-3 text-start font-medium">{t("colRole")}</th>
                <th className="px-3 py-3 text-start font-medium">القسم</th>
                <th className="px-3 py-3 text-start font-medium">{t("colStatus")}</th>
                <th className="px-5 py-3 text-end font-medium">{t("colActions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-navy/5">
              {staffList.map((s) => (
                <tr key={s.id} className="transition-colors hover:bg-navy/[0.015]">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-navy/10 text-sm font-medium text-navy">
                        {initials(s.name)}
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5 font-medium text-navy">
                          {s.name}
                          <button type="button" title="تعديل الاسم" aria-label={"تعديل اسم " + s.name} className="text-xs text-navy/40 hover:text-navy"
                            onClick={async () => {
                              const n = window.prompt("الاسم الجديد:", s.name);
                              if (n === null || !n.trim() || n.trim() === s.name) return;
                              try { await setStaffName(s.id, n); reload(); } catch { window.alert("تعذّر تغيير الاسم"); }
                            }}>✎</button>
                        </div>
                        <div className="text-xs text-navy/50">{s.email}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <select
                      className="rounded-lg border border-navy/15 bg-white px-2.5 py-1.5 text-sm text-navy outline-none focus:border-gold"
                      value={s.role}
                      // Your own role can't be changed here (an owner who becomes «sales» would lock themselves out of the owner tools).
                      disabled={s.id === user?.uid}
                      title={s.id === user?.uid ? "لا يمكنك تغيير دورك أنت" : undefined}
                      onChange={async (e) => {
                        await setStaffRole(s.id, e.target.value as StaffRole);
                        reload();
                      }}
                    >
                      <option value="sales">{tRole("sales")}</option>
                      <option value="manager">{tRole("manager")}</option>
                      <option value="admin">{tRole("admin")}</option>
                    </select>
                  </td>
                  <td className="px-3 py-3">
                    {s.role === "admin" ? (
                      <span className="text-xs text-navy/50">كل الأقسام</span>
                    ) : (
                      <select
                        className="rounded-lg border border-navy/15 bg-white px-2.5 py-1.5 text-sm text-navy outline-none focus:border-gold"
                        value={s.dept || "sale"}
                        aria-label={"قسم " + s.name}
                        onChange={async (e) => {
                          await setStaffDept(s.id, e.target.value as "sale" | "rent" | "both");
                          reload();
                        }}
                      >
                        <option value="sale">قسم البيع</option>
                        <option value="rent">قسم الإيجار</option>
                        <option value="both">البيع والإيجار</option>
                      </select>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                        s.active ? "bg-green-100 text-green-700" : "bg-gray-200 text-gray-600"
                      }`}
                    >
                      {s.active ? t("active") : t("inactive")}
                    </span>
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex items-center justify-end gap-1">
                      {resetMsg?.id === s.id && <span className="max-w-[220px] text-xs text-navy/60">{resetMsg.text}</span>}
                      <button
                        onClick={async () => {
                          if (resetAsk !== s.id) { setResetAsk(s.id); setResetMsg({ id: s.id, text: "اضغط مرة أخرى لإرسال رابط تغيير كلمة المرور إلى " + s.email }); return; }
                          setResetAsk(null);
                          const r = await sendResetLink(s.email);
                          setResetMsg({ id: s.id, text: r === "sent" ? "✓ أُرسل الرابط إلى " + s.email + " — يختار منه كلمة مرور جديدة" : r === "no_user" ? "هذا الحساب ليس له دخول (حساب تجريبي)" : r === "bad_email" ? "البريد غير صحيح" : "تعذّر الإرسال، حاول لاحقاً" });
                        }}
                        title="إرسال رابط تغيير كلمة المرور"
                        aria-label="إرسال رابط تغيير كلمة المرور"
                        className={"flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-navy/5 hover:text-navy " + (resetAsk === s.id ? "bg-gold/20 text-navy" : "text-navy/50")}
                      >
                        <Icon path={ICONS.key} className="h-4 w-4" />
                      </button>
                      {s.id !== user?.uid && <button
                        onClick={async () => {
                          if (s.active) {
                            if (!window.confirm("تجميد " + s.name + ": يُمنع من الدخول، وتُوزَّع كل عملائه وطلباته القائمة على بقية الفريق بالتساوي. متابعة؟")) return;
                            await setStaffActive(s.id, false);
                            try {
                              const r = await redistributeFrom(s.id, user?.uid ?? null);
                              setResetMsg({ id: s.id, text: r ? "✓ جُمّد، ووُزّع " + r.clients + " عميل و" + r.requests + " طلب مفتوح على: " + r.to.join("، ") : "جُمّد. لا يوجد موظفون آخرون لتوزيع عملائه عليهم — أضف موظفين ثم حوّل عملاءه من صفحة العملاء." });
                            } catch { setResetMsg({ id: s.id, text: "جُمّد الحساب، لكن تعذّر توزيع العملاء. حوّلهم من صفحة العملاء ← تحويل عملاء." }); }
                          } else {
                            await setStaffActive(s.id, true);
                            try {
                              const r = await restoreTo(s.id, user?.uid ?? null);
                              setResetMsg({ id: s.id, text: r.clients || r.requests ? "✓ فُعّل، وأُعيد إليه " + r.clients + " عميل و" + r.requests + " طلب مفتوح" : "✓ فُعّل الحساب" });
                            } catch { setResetMsg({ id: s.id, text: "فُعّل الحساب، لكن تعذّر إرجاع عملائه. حوّلهم من صفحة العملاء ← تحويل عملاء." }); }
                          }
                          reload();
                        }}
                        title={s.active ? "تجميد الحساب: يوقف الدخول ويوزّع عملاءه وطلباته" : "تفعيل الحساب: يعود له ما وُزّع منه"}
                        className={"flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition-colors " + (s.active ? "text-navy/60 hover:bg-navy/5 hover:text-navy" : "bg-gold/20 text-navy hover:bg-gold/30")}
                      >
                        <Icon path={ICONS.power} className="h-3.5 w-3.5" />
                        {s.active ? "تجميد" : "تفعيل"}
                      </button>}
                      {s.id !== user?.uid && (
                        <button
                          onClick={async () => {
                            if (delAsk !== s.id) { setDelAsk(s.id); setResetMsg({ id: s.id, text: "اضغط مرة أخرى للحذف النهائي: يُحذف الموظف وإيميله من النظام ومن Firebase" }); return; }
                            setDelAsk(null);
                            try { await deleteStaffAccount(s.id); setResetMsg(null); reload(); }
                            catch (e) { setResetMsg({ id: s.id, text: e instanceof Error ? e.message : "تعذّر الحذف." }); }
                          }}
                          title="حذف الموظف نهائياً"
                          aria-label="حذف الموظف نهائياً"
                          className={"flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-red-50 hover:text-red-600 " + (delAsk === s.id ? "bg-red-50 text-red-600" : "text-navy/50")}
                        >
                          <Icon path={ICONS.trash} className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
