import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appointmentTemplate, normalizeWhatsappPhone, sendNabrahAppointment, templatePayload } from "./nabrah-whatsapp.server";
import { listWhatsappInboxes, startWhatsappConversation, sendWhatsappMessage, getWhatsappMessages } from "./nabrah.server";
import { recoverLegacyReminder } from "./clinic";

vi.mock("./nabrah.server", () => ({ listWhatsappInboxes: vi.fn(), startWhatsappConversation: vi.fn(), sendWhatsappMessage: vi.fn(), getWhatsappMessages: vi.fn() }));
const template = { name: "sawti_appointment_reminder", language: "ar", text: "{{1}} / {{2}} / {{3}}", variables: ["name", "business", "when"] as const };
const input = { inboxId: "company-inbox", phoneNumberId: "123", to: "0530044027", kind: "24h" as const, body: "Reminder", values: { name: "أحمد", business: "العيادة", when: "3 ديسمبر 2026، 15:00", service: "كشف", mapUrl: "", instructions: "" } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NABRAH_APPOINTMENT_TEMPLATES", "");
  vi.mocked(listWhatsappInboxes).mockResolvedValue([{ id: "company-inbox", inbox_id: 1145, config: { phone_number_id: "123", api_key: "test-only-token", business_account_id: "456" } }]);
  vi.mocked(startWhatsappConversation).mockResolvedValue({ id: 7, inbox_id: 1145, can_reply: true });
  vi.mocked(sendWhatsappMessage).mockResolvedValue({ id: 99, status: "sent" });
  vi.mocked(getWhatsappMessages).mockResolvedValue({ payload: [{ id: 99, status: "delivered" }] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("company-scoped Nabrah appointment delivery", () => {
  it("recovers a legacy authentication rejection stamped as sent", () => {
    expect(recoverLegacyReminder("2026-12-01T12:00:01Z", { error: "Authentication Error", failedAt: "2026-12-01T12:00:02Z" })).toBe(true);
  });
  it("never replays an accepted message or a failure older than the send claim", () => {
    expect(recoverLegacyReminder("2026-12-01T12:00:01Z", { error: "Authentication Error", failedAt: "2026-12-01T12:00:02Z", providerId: "99" })).toBe(false);
    expect(recoverLegacyReminder("2026-12-01T12:00:03Z", { error: "Authentication Error", failedAt: "2026-12-01T12:00:02Z" })).toBe(false);
  });
  it("normalizes the company's Saudi local number", () => {
    expect(normalizeWhatsappPhone("0530044027")).toBe("+966530044027");
  });
  it("never sends through another company's inbox", async () => {
    const result = await sendNabrahAppointment({ ...input, inboxId: "other-company" });
    expect(result.ok).toBe(false);
    expect(startWhatsappConversation).not.toHaveBeenCalled();
    expect(sendWhatsappMessage).not.toHaveBeenCalled();
  });
  it("rejects a mismatched phone number ID even for an existing inbox", async () => {
    expect((await sendNabrahAppointment({ ...input, phoneNumberId: "999" })).ok).toBe(false);
    expect(sendWhatsappMessage).not.toHaveBeenCalled();
  });
  it("does not send free text outside the 24-hour window", async () => {
    vi.mocked(startWhatsappConversation).mockResolvedValue({ id: 7, inbox_id: 1145, can_reply: false });
    const result = await sendNabrahAppointment(input);
    expect(result).toMatchObject({ ok: false, retrySafe: true });
    expect(sendWhatsappMessage).not.toHaveBeenCalled();
  });
  it("allows an existing open customer-service window", async () => {
    expect(await sendNabrahAppointment(input)).toMatchObject({ ok: true, status: "sent", providerId: "99" });
    expect(startWhatsappConversation).toHaveBeenCalledWith("company-inbox", { contact_phone: "+966530044027" });
    expect(sendWhatsappMessage).toHaveBeenCalledWith(7, { content: "Reminder" });
  });
  it("blocks a pending template before sending and permits retry after approval", async () => {
    vi.stubEnv("NABRAH_APPOINTMENT_TEMPLATES", JSON.stringify({ "company-inbox": { "24h": template } }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [{ name: template.name, language: "ar", status: "PENDING" }] })));
    expect(await sendNabrahAppointment(input)).toMatchObject({ ok: false, retrySafe: true });
    expect(sendWhatsappMessage).not.toHaveBeenCalled();
  });
  it("sends the approved Arabic reminder through Nabrah even outside the window", async () => {
    vi.stubEnv("NABRAH_APPOINTMENT_TEMPLATES", JSON.stringify({ "company-inbox": { "24h": template } }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [{ name: template.name, language: "ar", status: "APPROVED" }] })));
    vi.mocked(startWhatsappConversation).mockResolvedValue({ id: 7, inbox_id: 1145, can_reply: false });
    expect((await sendNabrahAppointment(input)).ok).toBe(true);
    expect(sendWhatsappMessage).toHaveBeenCalledWith(7, {
      content: "أحمد / العيادة / 3 ديسمبر 2026، 15:00",
      template_params: { name: "sawti_appointment_reminder", language: "ar", processed_params: { "1": "أحمد", "2": "العيادة", "3": "3 ديسمبر 2026، 15:00" } },
    });
  });
  it("never labels provider acceptance as confirmed sending", async () => {
    vi.mocked(sendWhatsappMessage).mockResolvedValue({ id: 99, status: "pending" });
    vi.mocked(getWhatsappMessages).mockResolvedValue({ payload: [{ id: 99, status: "pending" }] });
    expect(await sendNabrahAppointment(input)).toMatchObject({ ok: true, status: "queued" });
  });
  it("marks a provider's explicit delivery failure as failed", async () => {
    vi.mocked(getWhatsappMessages).mockResolvedValue({ payload: [{ id: 99, status: "failed" }] });
    expect(await sendNabrahAppointment(input)).toMatchObject({ ok: false, retrySafe: true });
  });
  it("permits retry when the preflight service is temporarily unavailable", async () => {
    vi.mocked(listWhatsappInboxes).mockRejectedValue(new Error("unavailable"));
    expect(await sendNabrahAppointment(input)).toMatchObject({ ok: false, retrySafe: true });
    expect(sendWhatsappMessage).not.toHaveBeenCalled();
  });
  it("does not automatically replay an ambiguous network failure after submission", async () => {
    vi.mocked(sendWhatsappMessage).mockRejectedValue(new Error("network interrupted"));
    expect(await sendNabrahAppointment(input)).toMatchObject({ ok: false, retrySafe: false });
  });
  it("does not reuse templates configured for another company", () => {
    expect(appointmentTemplate(JSON.stringify({ "company-inbox": { "24h": template } }), "other-company", "24h")).toBeNull();
  });
  it("maps template variables by their approved positions", () => {
    expect(templatePayload({ ...template, variables: [...template.variables] }, input.values).template_params.processed_params)
      .toEqual({ "1": "أحمد", "2": "العيادة", "3": "3 ديسمبر 2026، 15:00" });
  });
});