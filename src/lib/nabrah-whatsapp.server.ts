import { z } from "zod";
import { listWhatsappInboxes, startWhatsappConversation, sendWhatsappMessage, getWhatsappMessages } from "./nabrah.server";

export type AppointmentMessageKind = "confirmation" | "24h" | "2h" | "followup" | "noshow";
const field = z.enum(["name", "business", "when", "service", "mapUrl", "instructions"]);
const templateSchema = z.object({
  name: z.string().min(1), language: z.string().min(1),
  text: z.string().min(1), variables: z.array(field),
});
const configSchema = z.record(z.record(templateSchema));
export type AppointmentTemplate = z.infer<typeof templateSchema>;
export type AppointmentVariables = Record<z.infer<typeof field>, string>;
export type AppointmentSendResult = {
  ok: boolean; status?: "sent" | "queued"; error?: string; providerId?: string; retrySafe?: boolean;
};

/** Configuration is scoped by inbox UUID, then reminder kind. Never guess an approved template. */
export function appointmentTemplate(config: string | undefined, inboxId: string, kind: AppointmentMessageKind) {
  if (!config) return null;
  try {
    const parsed = configSchema.safeParse(JSON.parse(config));
    return parsed.success ? parsed.data[inboxId]?.[kind] ?? null : null;
  } catch { return null; }
}

export function templatePayload(template: AppointmentTemplate, values: AppointmentVariables) {
  const processed_params: Record<string, string> = {};
  template.variables.forEach((key, index) => { processed_params[String(index + 1)] = values[key]; });
  return {
    content: template.text.replace(/\{\{\s*(\d+)\s*\}\}/g, (match, position: string) => processed_params[position] ?? match),
    template_params: { name: template.name, language: template.language, processed_params },
  };
}

export function normalizeWhatsappPhone(phone: string) {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^05\d{8}$/.test(digits)) digits = `966${digits.slice(1)}`;
  return /^\d{8,15}$/.test(digits) ? `+${digits}` : null;
}

/** Only the explicitly connected inbox can be used; never borrow another company's token. */
export async function sendNabrahAppointment(input: {
  inboxId: string; phoneNumberId: string | null; to: string;
  kind: AppointmentMessageKind; body: string; values: AppointmentVariables;
}): Promise<AppointmentSendResult> {
  const to = normalizeWhatsappPhone(input.to);
  if (!to) return { ok: false, retrySafe: true, error: "رقم العميل غير صالح" };
  let submitted = false;
  try {
    const inbox = (await listWhatsappInboxes()).find((row) => String(row.id) === input.inboxId);
    const config = inbox?.["config"] as Record<string, unknown> | undefined;
    if (!inbox || !input.phoneNumberId || config?.["phone_number_id"] !== input.phoneNumberId) {
      return { ok: false, retrySafe: true, error: "تعذر التحقق من صندوق واتساب المرتبط بالشركة" };
    }
    const template = appointmentTemplate(process.env["NABRAH_APPOINTMENT_TEMPLATES"], input.inboxId, input.kind);
    if (template) {
      // Read-only approval check using the provider's inbox credentials, kept strictly server-side.
      // Message delivery itself stays on Nabrah, not the Meta send endpoint.
      const token = config?.["api_key"];
      const waba = config?.["business_account_id"];
      if (typeof token !== "string" || typeof waba !== "string" || !/^\d+$/.test(waba)) {
        return { ok: false, retrySafe: true, error: "تعذر التحقق من اعتماد قالب التذكير" };
      }
      const url = new URL(`https://graph.facebook.com/v21.0/${waba}/message_templates`);
      url.searchParams.set("name", template.name);
      url.searchParams.set("fields", "name,status,language");
      const approvalResponse = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const approval = await approvalResponse.json() as { data?: { name: string; language: string; status: string }[] };
      if (!approvalResponse.ok || !approval.data?.some((row) => row.name === template.name && row.language === template.language && row.status === "APPROVED")) {
        return { ok: false, retrySafe: true, error: "قالب التذكير بانتظار اعتماد واتساب؛ ستتم إعادة المحاولة تلقائياً ما دام الموعد ضمن فترة التذكير" };
      }
    }
    const conversation = await startWhatsappConversation(input.inboxId, { contact_phone: to }) as {
      id?: number; inbox_id?: number; can_reply?: boolean;
    };
    if (!conversation.id || String(conversation.inbox_id) !== String(inbox.inbox_id)) {
      return { ok: false, retrySafe: true, error: "تعذر التحقق من محادثة العميل في الصندوق المرتبط" };
    }
    if (!template && conversation.can_reply !== true) {
      return { ok: false, retrySafe: true, error: "يلزم إعداد قالب واتساب معتمد لإرسال هذا التذكير خارج نافذة 24 ساعة" };
    }
    submitted = true;
    const message = await sendWhatsappMessage(conversation.id, template ? templatePayload(template, input.values) : { content: input.body });
    if (!message.id) return { ok: false, error: "لم يؤكد مزود واتساب قبول الرسالة" };
    // Accepted is not delivered: inspect the message status, without delaying the scheduled callback.
    let status = message.status;
    try {
      const messages = await getWhatsappMessages(conversation.id);
      status = messages.payload?.find((row) => row.id === message.id)?.status ?? status;
    } catch { /* Keep accepted messages queued; do not resend an ambiguous delivery. */ }
    if (status === "failed") return { ok: false, retrySafe: true, error: "رفض واتساب تسليم الرسالة؛ تحقق من القالب وصلاحية الربط", providerId: String(message.id) };
    return { ok: true, status: ["sent", "delivered", "read"].includes(status ?? "") ? "sent" : "queued", providerId: String(message.id) };
  } catch {
    return { ok: false, retrySafe: !submitted, error: "تعذر إرسال الرسالة عبر مزود واتساب؛ تحقق من الربط أو أعد المحاولة" };
  }
}