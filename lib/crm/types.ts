/**
 * Sales CRM record shapes (Firestore collections `clients`, `properties`,
 * `requests`, `tasks`, `chat`, `goals`, `hr`, `payroll`,
 * `attendance/{uid}/days`, and the `crm/settings` doc). Field names are
 * kept identical to the original artifact CRM so migrated data loads
 * unchanged. Timestamps are ISO strings; dates are `YYYY-MM-DD`;
 * `visitAt` is a local `YYYY-MM-DDTHH:MM`. See CLAUDE.md §5.
 */

export interface LogEntry {
  at: string;
  byId: string | null;
  type: string;
  text: string;
  propertyId?: string | null;
  /** Counted as a call in the figures (set from 2026-10-21; older entries are judged by their type, see isCall). */
  call?: boolean;
}

/** A client asked about one specific property (client 2026-11-07). Open while status is «متابعة» or «ممتاز». */
export interface Interest {
  id: string;
  propertyId: string | null;
  /** Kept so the row still reads if the property is deleted. */
  propertyTitle: string;
  unit?: string | null;
  note?: string | null;
  followUp: string | null;
  status: string;
  requestId?: string | null;
  by: string | null;
  at: string;
  history?: { at: string; by: string | null; result: string; note?: string | null }[];
  /** Came from a social ad lead form («سناب»/«تيك توك»; client 2026-11-14): listed in «اهتمامات الإعلان», not الاهتمامات. */
  origin?: string | null;
  /** When the automatic follow-up message went out (client 2026-11-30). */
  autoFollowAt?: string | null;
  autoFollowSkip?: boolean | null;
}

export interface Client {
  id: string;
  /** Department (2026-12-08): "rent" for rental clients; missing = sale (lib/crm/dept.ts). */
  deal?: "sale" | "rent" | null;
  interests?: Interest[];
  /** «إيقاف الرسائل» in the client file: this client gets no automatic WhatsApp follow-up while true. */
  noAutoFollow?: boolean | null;
  /** What was sent to this client per property from the CRM's «إرسال للعميل»: msg = property message, drive = photos link, pdf = project file (ISO time each). */
  sentProps?: Record<string, { msg?: string; drive?: string; pdf?: string }> | null;
  /** Opens of the client's tracked links per property (written by the server on /f/<code>, client 2026-12-01). */
  fileOpens?: Record<string, Partial<Record<"pdf" | "drive", { n: number; first: string; last: string }>>> | null;
  /** When the fourth-attempt WhatsApp message was sent; 48 h without a reply → «لا يوجد رد». */
  waSentAt?: string | null;
  name: string;
  phone: string | null;
  source: string | null;
  assignee: string | null;
  assignedAt?: string | null;
  assignedBy?: string | null;
  unseen?: boolean;
  escalatedFrom?: string | null;
  escalatedAt?: string | null;
  temp: string | null;
  status: string | null;
  nextCall: string | null;
  /** The employee chose «بدون موعد» on purpose: nothing sets a call date by itself until someone sets one. */
  noCall?: boolean;
  /** Ids of the last results saved from «متابعات اليوم» (2026-12-06): a second click or a retry of the same save is
   *  recognised and not recorded twice. */
  followOps?: string[];
  visitAt: string | null;
  visitProperty?: string | null;
  visitConfirmed?: boolean;
  /** Staff uid who added the client (from 2026-11-10); only they or a manager can delete the client. */
  createdBy?: string | null;
  notes: string | null;
  log: LogEntry[];
  lastUpdate?: string | null;
  lastUpdateAt?: string | null;
  interestIn?: string | null;
  // Demand fields mirrored from the client's latest request (legacy shape).
  purpose?: string | null;
  propTypes?: string[];
  /** Riyadh areas (شمال الرياض، شرق الرياض…) — required on new requests; districts are picked inside them. */
  zones?: string[];
  districts?: string | null;
  budget?: number | null;
  payment?: string | null;
  bank?: string | null;
  areaMin?: number | null;
  areaMax?: number | null;
  bedroomsMin?: number | null;
  floors?: string[];
  requirements?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Unit {
  name: string;
  type?: string | null;
  area?: number | null;
  price?: number | null;
  bedrooms?: number | null;
  /** Per-unit living rooms / bathrooms (they differ between unit models); copied to the website listing's unit row. */
  livingRooms?: number | null;
  bathrooms?: number | null;
  floor?: string | null;
  status?: string;
}

export interface Property {
  id: string;
  /** Department (2026-12-08): "rent" for rental stock; missing = sale (lib/crm/dept.ts). */
  deal?: "sale" | "rent" | null;
  /** Sequential property number (#1, #2, …) given automatically, for quick look-up (client 2026-10-25). */
  ref?: number;
  title: string;
  type: string | null;
  purpose: string | null;
  price: number | null;
  status: string | null;
  district: string | null;
  area: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  floor: string | null;
  priceNote: string | null;
  link: string | null;
  images: string[];
  videoLink: string | null;
  /** Google Drive folder/link with the property's photos — sent to the client as a link (client 2026-11-02). */
  driveLink?: string | null;
  /** Project file (PDF) uploaded to Firebase Storage, sent to the client's WhatsApp as a document. */
  pdfUrl?: string | null;
  pdfName?: string | null;
  /** Optional text sent with the project file (empty = the file alone). */
  pdfCaption?: string | null;
  ownerKind: string | null;
  contactName: string | null;
  contactPhone: string | null;
  commissionNote: string | null;
  developerId?: string | null;
  waMessage: string | null;
  units: Unit[];
  features: string | null;
  city: string | null;
  buildArea: number | null;
  livingRooms: number | null;
  floors: number | null;
  facing: string | null;
  streetWidth: number | null;
  age: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  /** Staff uid who added / last edited the property (missing on records from before 2026-10-13). */
  createdBy?: string | null;
  updatedBy?: string | null;
}

/** What a client wants. Requests carry their own stage through to deposit/sale. */
export interface Demand {
  /** Department (2026-12-08): "rent" for rental requests; missing = sale (lib/crm/dept.ts). */
  deal?: "sale" | "rent" | null;
  purpose?: string | null;
  propTypes?: string[];
  zones?: string[];
  districts?: string | null;
  budget?: number | null;
  payment?: string | null;
  bank?: string | null;
  areaMin?: number | null;
  areaMax?: number | null;
  bedroomsMin?: number | null;
  floors?: string[];
  requirements?: string | null;
}

export interface Request extends Demand {
  id: string;
  /** Sequential request number (ط-1, ط-2, …) given automatically, for quick look-up (client 2026-11-02). */
  ref?: number;
  clientId: string;
  /** مشتري (for himself) or مستثمر (client 2026-11-11); requests saved before have none and count as مشتري. */
  buyerType?: string | null;
  priority: string | null;
  source: string | null;
  notes: string | null;
  status: string;
  assignee: string | null;
  propertyId: string | null;
  /** Website requests: true until an employee records the first real update (opening/assigning doesn't count). */
  awaitingUpdate?: boolean;
  firstUpdateAt?: string | null;
  firstUpdateBy?: string | null;
  unit: string | null;
  price: number | null;
  commissionPct: number | null;
  deposit?: number | null;
  depositAt?: string | null;
  closedAt?: string | null;
  /** Staff uid who recorded the deposit / the sale (may differ from the assignee). */
  depositBy?: string | null;
  closedBy?: string | null;
  /** Deposit receipt (سند قبض): number, when and by whom it was first issued, and how the deposit was paid. */
  receiptNo?: string | null;
  receiptAt?: string | null;
  receiptBy?: string | null;
  payMethod?: string | null;
  payRef?: string | null;
  payerIdNo?: string | null;
  /** Notes printed on the receipt (e.g. terms agreed for this deposit). */
  receiptNote?: string | null;
  sent?: string[];
  /** The interest this request was opened from («ما ناسبه ويبي بديل» in «متابعات اليوم», 2026-12-06). */
  fromInterestId?: string | null;
  /** Why the request was closed from «متابعات اليوم» («لم يعد يبحث»). */
  closeNote?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Task {
  id: string;
  /** "wa4": the WhatsApp message after three unanswered calls (created automatically). */
  kind?: string | null;
  title: string;
  assignee: string | null;
  due: string | null;
  priority: string | null;
  clientId: string | null;
  propertyId: string | null;
  /** The follow-up action this task is about (`offer`/`interest`/`viewConfirm`/`viewResult`/`request` + record id;
   *  2026-12-06): it then shows once, on that card in «متابعات اليوم», and is done when the card's result is saved. */
  linkKind?: string | null;
  linkId?: string | null;
  notes: string | null;
  done: boolean;
  doneAt?: string | null;
  doneBy?: string | null;
  seen?: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Private message between two staff members (collection "dm"); only the two members can read it. */
export interface DirectMsg {
  id: string;
  members: [string, string];
  by: string;
  to: string;
  text: string;
  at: string;
  clientId: string | null;
  /** The request attached to the message, if any. */
  reqId?: string | null;
  read: boolean;
}

export interface ChatMsg {
  id: string;
  text: string;
  by: string;
  at: string;
  clientId: string | null;
  reqId?: string | null;
}

export interface Goal {
  id: string; // `${month}_${uid}`
  uid: string;
  month: string;
  calls: number | null;
  reqs: number | null;
  visits: number | null;
  deals: number | null;
  commission: number | null;
  note: string;
  /** Goals the manager writes himself (client 2026-11-04): a title, an optional target and the progress so far. */
  custom?: CustomGoal[];
  by?: string;
  updatedAt?: string;
}

export interface CustomGoal { id: string; title: string; target: number | null; done: number; unit?: string }

export interface HrDoc {
  name: string;
  url: string;
}

export interface HrFile {
  id: string; // staff uid
  jobTitle: string | null;
  contractType: string | null;
  hireDate: string | null;
  contractEnd: string | null;
  workStart: string | null;
  workEnd: string | null;
  /** Working weekdays, 0 = Sunday … 6 = Saturday (default Sunday–Thursday). */
  workDays?: number[] | null;
  /** Required hours per working day (default: shift end − start). */
  dailyHours?: number | null;
  salary: number | null;
  housing: number | null;
  transport: number | null;
  otherAllow: number | null;
  commissionPct: number | null;
  iban: string | null;
  docs: HrDoc[];
  notes: string | null;
}

export interface PayrollRow {
  id: string; // `${month}_${uid}`
  month: string;
  member: string;
  bonus?: number | null;
  deduction?: number | null;
  note?: string;
  paid?: boolean;
}

export interface AttendanceDay {
  id: string; // YYYY-MM-DD
  date: string;
  in: string | null;
  out: string | null;
  editedBy?: string;
  /** Where the check-in / check-out happened ({lat, lng, acc, dist from the office in m}). */
  inLoc?: { lat: number; lng: number; acc: number; dist: number | null } | null;
  outLoc?: { lat: number; lng: number; acc: number; dist: number | null } | null;
}

/** Automatic WhatsApp follow-up on sent offers (client 2026-11-30); see lib/crm/auto-follow.ts. */
export interface AutoFollow {
  on: boolean;
  /** Days after the offer was sent. */
  days: number;
  /** Wait in minutes instead of days (for a quick test, client 2026-11-30); null = use `days`. */
  minutes?: number | null;
  /** Each employee's sending number (staff uid → WhatsApp source id), e.g. a company number one employee uses. */
  numbers?: Record<string, string> | null;
  /** Message with «{الاسم}», «{العقار}», «{الموظف}». */
  text: string;
  /** Company number used when the client's employee has no linked number; null = only the employee's number. */
  source: string | null;
  /** When it was switched on: only offers sent from then on are followed up (no burst over old offers). */
  since: string | null;
}

export interface CrmSettings {
  salesManager: string | null;
  escalateDays: number;
  escalateOff: boolean;
  autoFollow?: AutoFollow;
  /** Printed on receipts (سند قبض): commercial registration, bank account, and the owner's signature (PNG data URL). */
  crNo?: string | null;
  bankName?: string | null;
  iban?: string | null;
  accountNo?: string | null;
  accountName?: string | null;
  signerName?: string | null;
  signature?: string | null;
  /** Seller details for tax invoices: VAT number and national address. */
  vatNo?: string | null;
  addrBuilding?: string | null;
  addrStreet?: string | null;
  addrDistrict?: string | null;
  addrCity?: string | null;
  addrPostal?: string | null;
  addrExtra?: string | null;
  /** Attendance location rule: office point, allowed radius (m), and whether it is enforced. */
  geoOn?: boolean;
  /** Set by the server once linked to ZATCA (Phase 2): issued invoices are then signed and sent automatically. */
  zatcaOn?: boolean;
  zatcaEnv?: "sandbox" | "simulation" | "production";
  officeLat?: number | null;
  officeLng?: number | null;
  officeRadius?: number | null;
}

/** One line of an invoice; the price is before VAT. */
export interface ZatcaResult {
  status: "معتمدة" | "مُبلّغ عنها" | "مرفوضة";
  env?: string;
  uuid?: string;
  icv?: number;
  hash?: string;
  qr?: string | null;
  errors?: string[];
  warnings?: string[];
  submittedAt?: string;
}
export interface InvoiceLine { desc: string; qty: number; price: number }

/**
 * Tax invoice (فاتورة ضريبية). Drafts can be edited or deleted; once issued the
 * invoice gets its sequential number, issue time and ZATCA QR and is frozen —
 * a manager can only cancel it (with a reason).
 */
export interface Invoice {
  id: string;
  no: string | null;
  seq: number | null;
  /** "standard" = to a business (buyer VAT number), "simplified" = to an individual. */
  kind: "standard" | "simplified";
  status: "مسودة" | "صادرة" | "ملغاة";
  issueAt: string | null;
  supplyDate: string | null;
  buyerName: string;
  buyerPhone: string | null;
  buyerVat: string | null;
  buyerCr: string | null;
  buyerAddress: string | null;
  /** Structured national address — required by ZATCA for standard (B2B) invoices. */
  buyerStreet?: string | null;
  buyerBuilding?: string | null;
  buyerDistrict?: string | null;
  buyerCity?: string | null;
  buyerPostal?: string | null;
  clientId: string | null;
  requestId: string | null;
  lines: InvoiceLine[];
  vatRate: number;
  subtotal: number;
  vat: number;
  total: number;
  notes: string | null;
  qr: string | null;
  /** "credit" = إشعار دائن (cancels `billingRef`), "debit" = إشعار مدين. Missing = a normal invoice. */
  docType?: "invoice" | "credit" | "debit";
  billingRef?: string | null;
  reason?: string | null;
  /** The credit note that cancelled this invoice. */
  creditNoteId?: string | null;
  /** ZATCA Phase 2 result, written by the server (app/api/zatca/submit). */
  zatca?: ZatcaResult | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  cancelledBy?: string | null;
  issuedBy?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** A status change kept on offers and viewings (who, when, what). */
export interface StageEvent { at: string; by: string | null; status: string; note?: string | null }

/** A property sent to a customer for one of their requests (collection "proposals", trial 2026-10-22). */
export interface Proposal {
  id: string;
  deal?: "sale" | "rent" | null;
  requestId: string;
  clientId: string;
  /** Empty for a property that isn't in the system (client 2026-11-08); its name and details are then below. */
  propertyId: string;
  propertyTitle?: string | null;
  note?: string | null;
  unit?: string | null;
  price?: number | null;
  sentAt: string;
  by: string | null;
  assignee: string | null;
  /** أُرسل · بانتظار الرد · مهتم · غير مناسب */
  status: string;
  feedback?: string | null;
  /** When to check back with the client about an offer they are interested in (YYYY-MM-DD; client 2026-11-09). */
  followUp?: string | null;
  /** When the automatic follow-up message was sent (or claimed), and by whose session (client 2026-11-30). */
  autoFollowAt?: string | null;
  autoFollowBy?: string | null;
  /** Marked «لا ترسل له»: handled without the automatic message. */
  autoFollowSkip?: boolean | null;
  history: StageEvent[];
  updatedAt: string;
}

/** A property viewing (collection "viewings", trial 2026-10-22). */
export interface Viewing {
  id: string;
  deal?: "sale" | "rent" | null;
  requestId: string | null;
  clientId: string;
  propertyId: string | null;
  /** A property not in the system (its name), when propertyId is empty (client 2026-11-10). */
  propertyTitle?: string | null;
  /** A visit on an interest of a client without a request (requestId is then null; client 2026-11-10). */
  interestId?: string | null;
  /** Local datetime "YYYY-MM-DDTHH:mm". */
  at: string;
  /** مجدولة · تمت · مؤجلة · ملغاة */
  status: string;
  feedback?: string | null;
  /** Follow-up date after the viewing. */
  followUp?: string | null;
  assignee: string | null;
  by: string | null;
  history: StageEvent[];
  createdAt: string;
  updatedAt: string;
}
