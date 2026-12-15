import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { activeStaffUid } from "@/lib/verify-staff";

/**
 * Reads a screenshot of a client chat (usually WhatsApp) and returns the request the client is asking for,
 * as a draft the employee reviews in the normal request form. Nothing is saved or sent from here.
 * Active staff only; the Anthropic key (ANTHROPIC_API_KEY) never reaches the browser.
 */

const MODEL = "claude-opus-5-5";
const TYPES = ["أرض", "فيلا", "فيلا مع شقة", "قصر", "بنتهاوس", "تاون هاوس", "شقة", "دور", "عمارة", "مزرعة", "استراحة", "أخرى"];
const ZONES = ["شمال الرياض", "شرق الرياض", "غرب الرياض", "جنوب الرياض", "وسط الرياض"];
const MEDIA = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const SYSTEM = `أنت تساعد موظفًا في شركة «بن سلمه العقارية» (تسويق عقاري في الرياض). أمامك محادثة مع عميل (لقطة شاشة أو نص المحادثة).
استخرج ما يطلبه العميل فقط من كلامه الظاهر في الصورة، ولا تخمّن ما لم يُكتب.

أعد JSON فقط (بدون شرح ولا علامات كود) بهذا الشكل، والحقل الذي لم يُذكر يكون null أو قائمة فارغة:
{
  "purpose": "شراء" أو "إيجار",
  "propTypes": [من هذه القيم فقط: ${TYPES.join("، ")}],
  "zones": [الجهات التي ذكرها من: شمال الرياض، شرق الرياض، غرب الرياض، جنوب الرياض، وسط الرياض. إن ذكر «شمال» أو «شمال الرياض» ضعها هنا ولا تضعها في districts],
  "districts": [أسماء أحياء الرياض كما كتبها العميل فقط، بدون كلمة «حي»],
  "budget": رقم بالريال (للإيجار: السنوي) أو null,
  "areaMin": رقم أو null,
  "areaMax": رقم أو null,
  "bedroomsMin": رقم أو null,
  "payment": "كاش" أو "بنك" أو "بنك + كاش" أو null,
  "requirements": "باقي الشروط في سطر واحد قصير (مصعد، دور معين، شارع، موعد دخول...) أو null",
  "clientPhone": "رقم جوال العميل كما يظهر في أعلى المحادثة أو في بطاقة جهة الاتصال (أرقام فقط مع رمز الدولة إن ظهر) أو null. رقم العميل هو الرقم الظاهر في رأس المحادثة وليس رقم صاحب اللقطة",
  "clientName": "اسم العميل كما يظهر في المحادثة (اسم الواتساب بدون علامة ~) أو null",
  "confidence": "high" أو "medium" أو "low",
  "unclear": "ما لم تفهمه أو تعارض في الصورة في سطر، أو null"
}

- إن ذكر العميل «ألف» أو «مليون» فحوّلها لرقم كامل (50 ألف = 50000). إن كان المبلغ إيجارًا شهريًا فاضربه في 12 وانبّه في unclear.
- إن لم تكن الصورة محادثة أو لا فيها طلب عقاري واضح، أعد كل الحقول فارغة وconfidence "low" واشرح في unclear.
- نوع الوحدة مهم: اقرأه بدقة من كلام العميل (فيلا، تاون هاوس، شقة، دور...) وإن ذكر أكثر من نوع فاذكرها كلها. لا تضف أي رقم هاتف غير رقم العميل.`;

function clean(raw: unknown) {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && isFinite(v) && v > 0 ? Math.round(v) : null);
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : null);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().replace(/^حي\s+/, "")) : []);
  return {
    purpose: o.purpose === "إيجار" ? "إيجار" : o.purpose === "شراء" ? "شراء" : null,
    propTypes: list(o.propTypes).filter((t) => TYPES.includes(t)),
    zones: list(o.zones).filter((z) => ZONES.includes(z)),
    districts: list(o.districts).slice(0, 8),
    budget: num(o.budget),
    areaMin: num(o.areaMin),
    areaMax: num(o.areaMax),
    bedroomsMin: num(o.bedroomsMin),
    payment: ["كاش", "بنك", "بنك + كاش"].includes(o.payment as string) ? (o.payment as string) : null,
    requirements: str(o.requirements),
    clientPhone: typeof o.clientPhone === "string" && /\d{9,}/.test(o.clientPhone.replace(/\D/g, "")) ? o.clientPhone.replace(/[^\d+]/g, "").slice(0, 16) : null,
    clientName: str(o.clientName)?.replace(/^~\s*/, "") || null,
    confidence: ["high", "medium", "low"].includes(o.confidence as string) ? (o.confidence as string) : "low",
    unclear: str(o.unclear),
  };
}

export async function POST(req: NextRequest) {
  const idToken = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!idToken) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    if (!(await activeStaffUid(idToken))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  } catch {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!process.env.ANTHROPIC_API_KEY) return NextResponse.json({ error: "no_key" }, { status: 503 });

  const b = (await req.json().catch(() => ({}))) as { image?: string; mediaType?: string; deal?: string; messages?: { fromMe?: boolean; text?: string }[] };
  const dealNote = "القسم الحالي في النظام: " + (b.deal === "rent" ? "الإيجار" : "غير محدد") + ". ";
  let content: Anthropic.Beta.Messages.BetaContentBlockParam[];
  if (Array.isArray(b.messages)) {
    const chat = b.messages.slice(-40).map((m) => (m.fromMe ? "الموظف: " : "العميل: ") + String(m.text || "").slice(0, 800)).join("\n").trim();
    if (!chat) return NextResponse.json({ error: "bad_image" }, { status: 400 });
    content = [{ type: "text", text: dealNote + "استخرج الطلب من هذه المحادثة (الأقدم أولًا). رقم العميل واسمه يأتيان من النظام فاتركهما null.\n\n" + chat }];
  } else {
    if (!b.image || typeof b.image !== "string" || !MEDIA.includes(b.mediaType || "")) return NextResponse.json({ error: "bad_image" }, { status: 400 });
    if (b.image.length > 6_000_000) return NextResponse.json({ error: "too_big" }, { status: 413 });
    content = [
      { type: "image", source: { type: "base64", media_type: b.mediaType as "image/jpeg" | "image/png" | "image/webp" | "image/gif", data: b.image } },
      { type: "text", text: dealNote + "استخرج الطلب من هذه المحادثة." },
    ];
  }

  const client = new Anthropic();
  try {
    const message = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 1500,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content }],
    });
    if (message.stop_reason === "refusal") return NextResponse.json({ error: "refusal" }, { status: 422 });
    const text = message.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("").trim();
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return NextResponse.json({ error: "unreadable" }, { status: 422 });
    let parsed: unknown;
    try { parsed = JSON.parse(m[0]); } catch { return NextResponse.json({ error: "unreadable" }, { status: 422 }); }
    return NextResponse.json({ request: clean(parsed) });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    if (error instanceof Anthropic.AuthenticationError) return NextResponse.json({ error: "bad_key" }, { status: 503 });
    if (error instanceof Anthropic.BadRequestError) return NextResponse.json({ error: "bad_request", detail: error.message }, { status: 400 });
    if (error instanceof Anthropic.APIError) return NextResponse.json({ error: "api_error", detail: error.message }, { status: 502 });
    return NextResponse.json({ error: "network" }, { status: 502 });
  }
}
