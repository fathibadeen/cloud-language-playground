# Roadmap

## Clinic reminders through Nabrah
- [x] Create and submit the Arabic utility template `sawti_appointment_reminder`; currently PENDING review.
- [x] Verify documented provider message/template sending contract.
- [x] Route reminders and confirmations through the company's connected provider; retain accurate failure and queued logs.
- [x] Add conditional recovery of legacy reminder authentication failures; accepted or ambiguous sends cannot be replayed.
- [x] Test provider routing, template approval gating and company isolation; live preflight correctly blocked the pending template without sending.
- [ ] Verify real patient delivery — blocked on WhatsApp template approval and publishing the changes.

## Payment monitoring review
- [x] Verify Moyasar authentication rejection: authenticated admin connection test reproduced HTTP 401 Invalid authorization credentials.
- [ ] Replace the rejected Moyasar credential — blocked on the administrator supplying a valid key through Payments settings.
- [x] Allow expired trials to reach billing and payment confirmation while keeping suspended companies blocked; five rule tests passed and the signed-in flow passed with an expired-trial response simulation.

## Phase 1 — critical SaaS gaps (done)
- [x] Enforce plan limits (agents, members, documents, numbers) in the database
- [x] Block suspended companies and expired trials from service routes, with billing exceptions for expired subscriptions
- [x] Real team invitations with accept page; protect the last owner and self-role changes

## Phase 2 — channel completeness (done)
- [x] WhatsApp inbound messages become customers, conversations, messages and AI replies
- [x] Knowledge documents are chunked and fed into the AI answers
- [x] Usage page reads real monthly usage and plan limits

## Phase 3 — product maturity (done except payments)
- [x] In-app notifications (usage 80%/100%, account events) with a header bell
- [x] Invoices with 15% VAT and printable simplified tax invoice
- [x] Public terms and privacy pages
- [x] Channel products: WhatsApp / Calls / Bundle plans, signup choice, channel-aware dashboard
- [x] Data export (JSON) and owner-initiated account closure
- [x] Admin: per-customer detail page and plan pricing/limits editor
- [x] Multiple companies per user with a company switcher

## Blocked
- [x] Nabrah voice: agent linking, call sync, outbound calls, SIP line linking, knowledge upload
- [ ] Real WhatsApp connections — code is done (Meta Embedded Signup from the admin panel, per-company encrypted tokens, webhook auto-registration); waiting for META_APP_ID / META_APP_SECRET / META_CONFIG_ID (+ optional META_REDIRECT_URI, META_GRAPH_API_VERSION)

## Phase 4 — remaining
- [x] Public homepage: stronger hero/navigation contrast and live web voice-agent demo
- [ ] Real payments (provider not chosen yet)
- [x] Notification center: DB-trigger alerts (bookings, no-shows, missed calls, handoff, payments, channel errors, subscription ending), customer preferences page, admin bell
- [ ] Email delivery of critical alerts — blocked on the owner setting up a sender email domain
- [ ] Add verified social-proof metrics once real call and company counts are approved
