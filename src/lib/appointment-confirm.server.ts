/**
 * Sends the instant WhatsApp confirmation for a new appointment through the
 * company's connected provider. Best effort: failures become a notification.
 */
import { confirmationText, needsInstantConfirmation } from "@/lib/clinic";
import { sendWhatsappAppointment } from "@/lib/whatsapp-appointment.server";

export async function sendAppointmentConfirmation(appointmentId: string): Promise<{ sent: boolean; reason?: string }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: a } = await supabaseAdmin
    .from("appointments")
    .select("id, company_id, customer_name, customer_phone, service_name, start_time, source, status")
    .eq("id", appointmentId)
    .maybeSingle();
  if (!a) return { sent: false, reason: "not_found" };
  if (a.status !== "confirmed" || !needsInstantConfirmation(a.source, a.customer_phone)) return { sent: false, reason: "not_needed" };

  const [{ data: co }, { data: cs }, { data: bs }] = await Promise.all([
    supabaseAdmin.from("companies").select("name").eq("id", a.company_id).maybeSingle(),
    supabaseAdmin.from("clinic_settings").select("map_url").eq("company_id", a.company_id).maybeSingle(),
    supabaseAdmin.from("booking_settings").select("timezone").eq("company_id", a.company_id).maybeSingle(),
  ]);

  const when = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: bs?.timezone || "Asia/Riyadh",
  }).format(new Date(a.start_time));
  const body = confirmationText({ business: co?.name ?? "", name: a.customer_name, when, service: a.service_name, mapUrl: cs?.map_url ?? null });
  const res = await sendWhatsappAppointment({ companyId: a.company_id, to: String(a.customer_phone), kind: "confirmation", body,
    values: { name: a.customer_name ?? "عميلنا", business: co?.name ?? "", when, service: a.service_name ?? "موعد", mapUrl: cs?.map_url ?? "", instructions: "" } });
  if (!res.ok) {
    await supabaseAdmin.rpc("push_notification", {
      _company_id: a.company_id, _category: "channel", _type: `confirmation_failed:${a.id}`,
      _title: "تعذر إرسال تأكيد الموعد عبر واتساب", _body: `${a.customer_name ?? a.customer_phone}: ${res.error ?? "خطأ"}`,
      _link: "/dashboard/whatsapp", _severity: "warning",
    });
    return { sent: false, reason: res.error ?? "send_failed" };
  }
  return res.status === "sent" ? { sent: true } : { sent: false, reason: "queued" };
}
