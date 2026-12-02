import { sendNabrahAppointment, normalizeWhatsappPhone, type AppointmentMessageKind, type AppointmentVariables, type AppointmentSendResult } from "./nabrah-whatsapp.server";

/** Shared transport for scheduled reminders and instant booking confirmations. */
export async function sendWhatsappAppointment(input: {
  companyId: string; to: string; kind: AppointmentMessageKind; body: string; values: AppointmentVariables;
}): Promise<AppointmentSendResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: account, error } = await supabaseAdmin.from("whatsapp_accounts")
    .select("provider, phone_number_id, webhook_verify_token")
    .eq("company_id", input.companyId).eq("is_active", true).limit(1).maybeSingle();
  if (error || !account) return { ok: false, error: "لا يوجد رقم واتساب مربوط بالشركة" };
  if (account.provider === "nabrah_omni") {
    if (!account.webhook_verify_token) return { ok: false, error: "بيانات صندوق واتساب غير مكتملة" };
    return sendNabrahAppointment({ ...input, inboxId: account.webhook_verify_token, phoneNumberId: account.phone_number_id });
  }
  const to = normalizeWhatsappPhone(input.to);
  if (!to) return { ok: false, error: "رقم العميل غير صالح" };
  const meta = await import("./meta.server");
  const token = await meta.loadCompanyWhatsappToken(input.companyId);
  // Never fall back to a global key, which could send as a different company.
  if (!token || !account.phone_number_id) return { ok: false, error: "بيانات تفويض واتساب للشركة غير مكتملة" };
  try {
    const result = await meta.sendMetaText(account.phone_number_id, token, to.slice(1), input.body);
    return result.ok ? { ok: true, status: "queued", ...(result.providerId ? { providerId: result.providerId } : {}) }
      : { ok: false, error: "رفض واتساب الرسالة؛ تحقق من التفويض ونافذة الرد" };
  } catch { return { ok: false, error: "تعذر الاتصال بواتساب" }; }
}