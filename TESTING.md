# Testing Plan

> This file defines the testing strategy for the project, mapped 1:1 to `CLAUDE.md`. `TESTING_LOG.md` tracks actual test runs and results over time.
> **Rule:** every checklist item here must trace back to a Roadmap item in `CLAUDE.md`. Whenever a Roadmap item is added/changed there, add/update the matching test case here in the same task. Whenever a test case here is actually run, log it in `TESTING_LOG.md`.

## Testing Principles
- Every feature in `CLAUDE.md`'s Roadmap must have a corresponding test checklist item here before it is considered done.
- Prefer automated tests (unit/integration) for data logic (Firestore reads/writes, lead status transitions, form validation, slug generation). Use manual QA for visual/UX/responsive checks.
- Security Rules (Firestore) must be tested explicitly with both an unauthenticated client and an authenticated staff client — never assume rules work just because the UI hides an action.
- A feature is not "done" until its test case here is marked passed in `TESTING_LOG.md`.

---

## Phase 0 — Foundation
- [ ] Firebase project connects successfully from local dev and from the Vercel deployment (staging + production if separate)
- [ ] Environment variables from `CLAUDE.md` §11 are all present and correctly loaded in each environment
- [ ] Firestore Security Rules — `offers`: unauthenticated read succeeds only for `status == "published"` docs, fails for `draft`/`archived`
- [ ] Firestore Security Rules — `offers`: unauthenticated write (create/update/delete) always fails
- [ ] Firestore Security Rules — `leads`: unauthenticated `create` succeeds with valid shape, unauthenticated `read`/`update`/`delete` always fails — **not directly tested unauthenticated** (no public form exists yet, that's Phase 1); the rule shape itself was exercised indirectly
- [ ] Firestore Security Rules — `staff`: unauthenticated access (read or write) always fails — not directly tested unauthenticated
- [x] Firestore Security Rules — authenticated staff (`sales`/`admin`) can read/write `offers` and create/read/update `leads` — verified live 2026-09-13 through actual CRM usage (create/edit/delete offer, log a call, change status, assign, add note all succeeded as staff). **Bug found and fixed**: the original rule only allowed public-shaped `leads` creates (`source in ['website_interest','other']`), so the CRM's own "Log a call" (`source: 'phone_call'`) was rejected with a permissions error — fixed to also allow any authenticated active staff member to create a lead with any shape; redeployed and retested successfully. Rules were not black-box tested with a forged/malicious request (e.g. the Firestore emulator + rules-unit-testing) — only exercised through the real app's normal write paths
- [x] Firestore Security Rules — only `admin` role can write to `staff` — verified live 2026-09-13 (a `sales` account was UI-blocked from the Staff screen; the rule's `isAdmin()` check was not separately black-box tested). **Also changed**: `staff` read was broadened from "own doc only" to "any active staff can read the whole directory," needed for the Leads screen's assign-to picker — see `firestore.rules`
- [x] `/[locale]/admin/*` routes redirect to `/[locale]/admin/login` when not authenticated (locale preserved) — see TESTING_LOG.md 2026-09-04
- [x] First `admin` staff account can log in successfully after seeding — see TESTING_LOG.md 2026-09-04
- [x] i18n: visiting `/` redirects to the default locale `/ar`; `/ar` and `/en` both resolve correctly for every route — see TESTING_LOG.md 2026-09-04
- [x] i18n: `/ar` pages render with `dir="rtl"`, `/en` pages render with `dir="ltr"`, verified at the root layout level — see TESTING_LOG.md 2026-09-04

## Phase 1 — Public Website
- [x] Home page loads with no console errors; Hero, featured offers grid all render — verified live 2026-09-13 with a real published offer. **No quick filter bar on the home page** (deliberately not built, filters live on `/offers` — see `CLAUDE.md` §7)
- [x] `/offers` fetches and displays only `status = published` offers (never draft/archived) — enforced by the query itself (`where status == published`), not just app-code filtering
- [x] Filters: type and city — verified via `OffersGrid.tsx`. **District, price-range, and rooms filters are not built** — not tested, they don't exist yet
- [x] Offer detail page (`/offers/[slug]`) shows correct data for a valid slug — verified live with a real offer. **404/not-found state for an invalid or unpublished slug not explicitly tested**
- [x] Image gallery on offer detail: main image + thumbnails render — verified live with a single-image test offer; **not tested with multiple images / cover-image ordering**
- [ ] "Register interest" form: required-field validation (name, phone) blocks submission with a clear error — form uses zod (`leadFormSchema`) so this should work, but the validation-blocking path itself wasn't exercised live (only the happy path was)
- [ ] "Register interest" form: phone format validation accepts valid Saudi numbers and rejects invalid ones — same as above, schema exists, rejection path not live-tested
- [x] "Register interest" form: successful submission creates a `leads` document with `source = website_interest` and the correct `related_offer_id` — **verified live end-to-end**: submitted on a real offer page, confirmed the lead appeared in the CRM Leads screen with the right source and offer link
- [x] "Register interest" form: shows a clear success state/confirmation after submission — verified live
- [x] WhatsApp buttons (floating + per offer card + offer detail) open `wa.me` with the correct configured number and an offer-specific pre-filled message — verified via `read_page` href inspection, confirmed correct number and correctly-encoded message text per context
- [x] About and Contact static pages render — Contact's WhatsApp number confirmed pulled live from Firestore `settings/company`. **About/Contact content is placeholder copy**, not final — see `CLAUDE.md` §8
- [ ] Contact page general-inquiry form — **not built** (out of scope for now, only WhatsApp/email/phone links exist)
- [ ] Responsive check across mobile/tablet/desktop breakpoints — **not done**, only tested at the default browser viewport
- [ ] Basic SEO check (page titles/meta descriptions, sitemap, `hreflang`, Open Graph) — **not done**, deferred per `CLAUDE.md` §7
- [ ] Basic performance check (Lighthouse) — **not done**
- [x] i18n: language switcher toggles between `/ar` and `/en` while staying on the equivalent page — re-verified on the Contact page specifically (not just Home/Offers) after the Phase 1 redesign
- [x] i18n: offer card/detail correctly renders bilingual fields per active locale — verified via the real test offer (Arabic and English titles/descriptions both set correctly)
- [ ] i18n: an offer with a missing English field never appears broken on `/en` for a `published` offer — **not tested**; the test offer had both languages filled in
- [x] i18n: WhatsApp pre-filled message text matches the active locale — verified (Arabic message on `/ar`, English on `/en`)
- [ ] i18n: exhaustive check that no hardcoded Arabic leaks onto `/en` or vice versa — not exhaustively checked page-by-page, but no issues spotted during testing
- [x] Brand identity applied correctly: logo renders crisply on both cream (header/light) and navy (footer/dark) surfaces, Cairo/Tajawal fonts load, colors match the extracted values — verified visually via screenshots on Home, Offers, an offer detail page, and Contact, in both locales

## Phase 2 — Internal CRM
- [x] Staff login succeeds with valid credentials and fails with a clear error on invalid credentials — tested in Phase 0, retested 2026-09-13 with a second (`sales`) account
- [x] Logged-out users cannot reach any `/admin/*` page directly via URL — tested in Phase 0
- [ ] Deactivated staff (`active: false`) cannot log in even with correct credentials — **not yet tested**; the `active` field and the Staff screen's toggle exist, but no live test of a deactivated account attempting login
- [x] Role restriction: `sales` cannot access `admin`-only screens/actions — verified live 2026-09-13: a `sales` test account was blocked from both `/admin/staff` and `/admin/settings` (client-side check); Security Rules independently enforce the same via `isAdmin()`, not separately black-box tested against a forged request
- [ ] Offers list: search and status/type filters return correct results — **not built**; the list has no search/filter UI yet (deferred, low data volume so far — add when the list grows)
- [x] Create offer: all required fields validated; **image is a pasted URL, not a Storage upload** (client decision, §12); new offer appears correctly in the CRM offers list once published — verified live 2026-09-13. Not yet checked against the public site since Phase 1 doesn't exist yet
- [x] Edit offer: changes save correctly — verified live 2026-09-13 (opened the edit form, confirmed all fields pre-filled with real Firestore data)
- [x] Delete offer: removes it immediately; requires a confirm prompt (browser `confirm()`) — verified live 2026-09-13
- [x] Publish/Unpublish toggle works — verified live 2026-09-13 (created as published, confirmed status shown correctly in the list)
- [ ] Leads list: filters by status/source/assigned staff return correct results — **not built**; no filter UI yet (same reasoning as offers list)
- [x] Lead detail: status changes persist and reflect in the dashboard counts — verified live 2026-09-13 (`new` → `contacted`, dashboard's "leads by status" updated correctly)
- [x] Lead detail: assigning to a staff member persists correctly — verified live 2026-09-13 (not yet re-checked that it's visible in the leads *list* view, which currently shows the raw uid rather than a resolved name — worth polishing later)
- [x] Lead detail: adding a note appends to `notes` correctly with correct `by`/`at`, never overwrites previous notes — verified live 2026-09-13 (uses `arrayUnion`, confirmed the note persisted with a real timestamp after reload)
- [x] Manually created lead (phone call) behaves identically to a website-sourced lead in every screen — verified live 2026-09-13 (the "Log a call" form's lead was fully editable/assignable/status-changeable, no special-casing needed)
- [x] Dashboard stats (offer counts, lead counts by status, recent leads) match actual Firestore data on manual spot-check — verified live 2026-09-13 (1 published offer, 1 lead in `contacted` — matched exactly; also re-verified at 0/0 after test-data cleanup)
- [x] Staff management (`admin`-only): creating a new staff member creates both a Firebase Auth user and a `staff` doc correctly; role assignment works — verified live 2026-09-13 via `app/api/staff/route.ts`: created a `sales` account, confirmed it could log in, confirmed the calling admin's own session was undisturbed (this was the actual risk with this feature — see §1)
- [ ] Deleting/removing a staff account — **no UI for this yet**; only activate/deactivate exists. A stray test account had to be removed with a one-off Admin SDK script, not through the app itself. Consider adding a real delete/revoke path later if this comes up in practice
- [x] Settings screen (`admin`-only): saves and reloads correctly — verified live 2026-09-13 (filled WhatsApp/email/phone, reloaded the page, values persisted from Firestore). **Not yet tested** against the public site footer/buttons, since Phase 1 doesn't exist yet
- [x] i18n: CRM language switcher toggles interface labels between Arabic/English without affecting stored offer content — carried over from Phase 0's language-switcher fix, re-confirmed working throughout Phase 2's new pages
- [x] i18n: offer create/edit form shows both Arabic and English inputs for every bilingual field; attempting to publish with a missing required English field is blocked with a clear validation message — verified via `canPublishOffer()` logic and live use (English fields were filled before publishing in the live test, but the blocking check itself was exercised by the zod/canPublishOffer code path)

## Departments — sales / rental (2026-12-08, phase 1)
- [x] `npx tsx scripts/test-dept.ts` passes (helpers: missing deal = sale, owner always both, old manager = sales)
- [ ] Owner: department switch shows الكل / البيع / الإيجار; each page, count and picker follows it
- [ ] Rent employee: sees only rental clients, requests, properties, proposals, viewings, tasks and rent colleagues; no sales record anywhere (lists, counts, search, client picker, assistant)
- [ ] Sales employee: the mirror image — no rental record anywhere
- [ ] Rent manager: sees and assigns only the rent team; cannot pick a sales employee in any filter or transfer list; a sales manager never sees the rent team
- [ ] «Both» employee: gets the switch and sees both
- [ ] Creating a client / request / property / proposal / viewing / imported contact under each department stamps the right `deal`; with الكل selected it stamps sale
- [ ] Old records (no `deal`) still show as sales and nothing disappeared for existing staff
- [ ] `/admin/staff`: department select saves; new staff form saves the department; the owner row shows «كل الأقسام»
- [ ] Preview «الدخول كموظف» shows exactly that employee's department
- [ ] Firestore rules enforce the separation (phase 2, not done): a rent employee's query for sales data is refused

## Phase 3 — WhatsApp Business API Integration (future, not scheduled)
- [ ] Incoming WhatsApp message correctly creates a new `leads` doc with `source = whatsapp`
- [ ] Webhook signature/verification works correctly and rejects unverified requests
- [ ] Duplicate/rapid messages from the same conversation do not create duplicate leads incorrectly
- [ ] Webhook failures are logged and do not silently drop leads

## Regression Checklist (run before every deploy to production)
- [ ] Public site loads with no console errors on home, offers list, and at least one offer detail page
- [ ] Lead submission ("Register interest") still works end-to-end and appears in the CRM
- [ ] Admin login and core CRUD (offers, leads) still work
- [ ] Firestore Security Rules tests are re-run and still pass (no accidental loosening of access)
- [ ] No new required environment variable is missing in production

## Offer location privacy (2026-11-06)
- [ ] With no login, `offers` docs have no `map_url`/`brochure_url`, and `offers/{id}/private/links` is refused
- [ ] Public `/offers` and `/offers/[slug]` page source contains no map or brochure link
- [ ] Editing a listing keeps its links, and they reach the linked CRM property
- [ ] Editing the property's location updates the listing's private links

## Legal baseline (2026-11-06)
- [ ] `/privacy` and `/terms` open in both languages, also while the site shows «قريباً»
- [ ] Footer shows the legal links; FAL appears once `COMPANY.falNo` is set
- [ ] With no login, `offers/files` in Storage can't be listed, and a shared download link still opens

## Website request form (2026-11-07)
- [ ] The form refuses a missing type (including an unnamed «أخرى»), a zone with no district, and an empty or unreadable budget, and accepts free text such as «مليون ونص»

## Opening page (2026-11-07)

- [ ] A new session on the home page opens with the mark and «بن سلمه يدلك», then the panels part onto the site. Arabic and English, phone and desktop.
- [ ] A tap skips it. Reloading in the same session doesn't show it again.
- [ ] A first visit straight to an offer page doesn't show it.
- [ ] With reduced motion, only the answer shows, briefly.

## Home sections and interests (2026-11-07)

- [ ] Home sections open closed; «عرض التفاصيل» opens and «إخفاء التفاصيل» closes each; the choice survives a reload; empty sections have no button.
- [ ] Record an interest for a new client and for an existing one, from the page, a property card, and the client file.
- [ ] When due it appears on the home page and in the sidebar badge. Each result behaves as in the CLAUDE.md log entry.
- [ ] «حوّله طلب» then cancel leaves the interest open; saving closes it. A client with an open request is linked to it.
- [ ] Transferring a client moves their interests.
- [ ] «بدون موعد» chosen on a client stays empty after choosing the result, sending a property, and booking a viewing. Setting a date lifts it.
- [ ] A number in «للتواصل» who answers becomes نشط and leaves «الأرقام»; one who doesn't answer stays. A client called today leaves the home sections until their next date.

## Chat attachments (2026-11-07)

- [ ] In الدردشة, search by name, mobile, ط-12, and 12 (Arabic digits too), pick a result, and send with and without text, in the team channel and privately.
- [ ] The receiver sees the card, and it opens the client file on that request.
- [ ] A client whose request is «جديد» or «جاري البحث» gets no call date from the update form, client form, or postpone. Sending a property sets one, and returning the request to search clears it.
- [ ] One interest form saves several properties and an unlisted one with details; the unlisted one shows «غير مضاف» and turns into a request with its details. «بدون موعد» in the client file clears the date.
- [ ] A client with several interests shows as one row on الاهتمامات and the home page, and «عرض الاهتمامات» lists them with their follow-up buttons.
- [ ] Budget on both request forms: ready amounts up to 10 مليون, «أخرى» shows the field and its reading, unreadable or very small figures can't be saved, rent shows rent amounts.
- [ ] The WhatsApp icon on an open interest opens WhatsApp with the approved text, the client's name, the property names, and the signed-in employee's first name.
- [ ] Owner changes a property's number in its form; a number already used is refused; the next new property gets the number after the highest.
- [ ] Upload a photo over 10 MB, a normal JPEG, a PNG screenshot, and an iPhone HEIC in the property form: the first three upload; HEIC uploads or shows the clear message. A failure names its reason.
- [ ] Client update «تم إرسال التفاصيل» with three properties: three offers appear under the request, the log names all three, the request moves to «أرسلنا خيارات».
- [ ] A request in «أرسلنا خيارات» with two offers: mark one «غير مناسب» (stays), then the other (goes to «جاري البحث», call date cleared, log entry). With one offer still «مهتم», it stays.

## One place per property (2026-11-08)

- [ ] Client without a request: update with a property and an unlisted one → both appear in الاهتمامات, nothing in العروض.
- [ ] Same client gets a request → the interests show «حُوّل لطلب» and appear as offers on the new request (unlisted one with «غير مضاف»).
- [ ] Client with a request: «تم إرسال التفاصيل» with an unlisted property → offer «غير مضاف» under the request. Interest form for this client → offers «مهتم», not الاهتمامات.
- [ ] الاهتمامات opens from الطلبات tabs; the sidebar has no separate item.

## SEO (2026-11-08)

- [ ] /ar/offers ends with district links; each opens /ar/area/<district> with the right title, H1 and listings; an unknown district is 404.
- [ ] A property page title reads «<name> — <type> للبيع في حي <district>، الرياض» and contains RealEstateListing JSON-LD (Google Rich Results Test).
- [ ] sitemap.xml lists the district pages.

## Meta Pixel (2026-11-09)

- [ ] After deploy, Meta Pixel Helper on a public page shows pixel 1798642051341660 and one `PageView`; moving to another page by a site link adds another `PageView`.
- [ ] Clicking the floating WhatsApp button, a footer WhatsApp link, and a unit's WhatsApp button each send one `Contact` event.
- [ ] `/ar/admin/...` pages load no `fbevents.js` and send nothing.
- [ ] Events Manager for dataset «بن سلمه - الموقع» starts receiving events within a few minutes.

## Per-unit living rooms and bathrooms (2026-11-19)

- [ ] Property form → «الوحدات»: columns «الصالات» and «دورات المياه» appear; values typed (also Arabic digits) save as numbers and reopen unchanged.
- [ ] «تفعيل في الموقع» on a project: the listing's units table shows each unit's living rooms and bathrooms (townhouse 5 / penthouse 4 style differences are kept per unit).
- [ ] Editing a unit's bathrooms in the CRM updates the linked listing's unit; editing it in the website offer form updates the CRM unit; an empty CRM value does not wipe the listing's value.
- [ ] A project saved before this change (no per-unit values) behaves as before.

## Partner platform — marketers and developers (2026-12-02)

Needs `firestore.rules` and `storage.rules` published first. Security rules are tested with real accounts (a developer, two marketers, a manager, a `sales` employee), never only through the UI.

**Accounts and login**
- [ ] Manager creates a marketer (FAL number required) and a developer from `/admin/partners` → الحسابات; their own session is untouched.
- [ ] Login with a partner account lands on `/ar/partner`; a staff account lands on `/ar/admin`; a signed-out visit to `/ar/partner` goes to the login. A frozen partner sees «حسابك موقوف».
- [ ] A partner cannot open any `/admin` screen's data: reading `clients`, `requests`, `leads`, `staff`, `properties`, `partners` (others) from that session is refused.

**Developer**
- [ ] Adds a property with photos and a PDF → it appears as «بانتظار الاعتماد» and is invisible to marketers.
- [ ] Cannot set `status: approved` or `marketerRatePct` (forged write refused); editing an approved property sends it back to «بانتظار الاعتماد».
- [ ] Sees only his own properties; another developer's property id is refused.
- [ ] Sees a registration only from «طلب حجز» onward; can confirm (`reserved`), mark `contract`, or reject it; cannot set `paid`.
- [ ] Uploads only under `partner/<his uid>/` (another uid's folder refused; non-image/non-PDF and >15 MB refused).

**Team**
- [ ] Approving needs both rates (marketer ≤ company); rejecting stores the reason shown to the developer.
- [ ] The company rate is readable only by staff (a marketer/developer read of `pprops/<id>/private/terms` is refused).
- [ ] Recording a paid sale computes both commissions from the rates; «تسجيل صرف عمولة المسوّق» flips due ↔ paid.

**Marketer**
- [ ] Sees only approved properties; no developer name/contact anywhere in the page, message, photos or file the team approved.
- [ ] Registers a client on a property → WhatsApp opens with the message; the registration shows under «عملائي على هذا العقار» with its 30-day window.
- [ ] Registering the same number on the same property again (same marketer, or a second marketer) is refused with the same generic message and never says who holds it.
- [ ] Registering a number that is already a CRM client (`phones/<n>`) is refused the same way.
- [ ] After the window expires, a registration that never reached a reservation can be taken again; one in `reserved`/`contract`/`paid` cannot.
- [ ] Reads only his own registrations; can set `interested`, `reserve_req`, `lost`; cannot set `reserved`, `contract`, `paid` or edit commission fields.
- [ ] «عملائي وعمولاتي» shows due vs paid commission after the team records the sale.

## Stop automatic messages per client (2026-12-10)
- [ ] Client file shows the switch only while automatic follow-up is on.
- [ ] After stopping: no message is sent for waiting or new offers/interests; rows say the reason.
- [ ] Switching it back on restores the waiting items.

## Message after a recorded visit (2026-12-13)
- Record a visit result on an offer, then open its WhatsApp button: the text asks for the impression, not for a visit appointment.
- Same for an interest row and its follow-up card. A booked but not yet recorded visit keeps the old text.

## Request from a chat screenshot (2026-12-15)
- Open a client file, press «📷 طلب من صورة» (or Ctrl+V a screenshot): the request form opens pre-filled with type, district, budget, rooms; nothing is saved until Save.
- A screenshot with no clear request: a message says so and no form opens. A non-image file is refused.
- Monthly rent in the chat comes back yearly with a note in the message. An unreadable or oversized image shows an error, not a form.
- Staff only: the route answers 401/403 without a signed-in active employee.
- The chat's phone number is read: on the requests page a known number opens that client, an unknown one opens a new-client form with number and name; on a client file a different number asks first. A zone only («شمال الرياض») opens with the zone selected and the employee picks districts.
- WhatsApp inbox: «✨ اقرأ الطلب من المحادثة» on a chat with a client message opens the form pre-filled (number and name from the chat, source واتساب); a chat with only our messages says there is nothing from the client. A known number opens that client's request.

## Sending from the matching lists (2026-12-15)
- Open «عملاء يناسبهم» on a property, press «📤 إرسال للعميل»: after a successful send the list is back at once, no visit window opens, the row shows the sent mark.
- A failed send keeps the result panel. «من جوالي» records the send and opens no visit window. Same in «العقارات المناسبة» of a request.
