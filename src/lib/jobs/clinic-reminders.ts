/**
 * Clinic reminders job: 24h / 2h reminders, post-visit follow-up and no-show
 * recovery over WhatsApp. Bounded batch; each send is stamped so reruns skip it.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { dueReminder, reminderText, recoverLegacyReminder, type ReminderKind } from "@/lib/clinic";
import { sendWhatsappAppointment } from "@/lib/whatsapp-appointment.server";

const BATCH = 100;
const COLUMN: Record<ReminderKind, "reminder_24h_at" | "reminder_2h_at" | "followup_at" | "noshow_contacted_at"> = {
  "24h": "reminder_24h_at",
  "2h": "reminder_2h_at",
  followup: "followup_at",
  noshow: "noshow_contacted_at",
};
const TOGGLE: Record<ReminderKind, "reminder_24h" | "reminder_2h" | "followup_enabled" | "noshow_recovery"> = {
  "24h": "reminder_24h",
  "2h": "reminder_2h",
  followup: "followup_enabled",
  noshow: "noshow_recovery",
};

export async function run() {
  const now = new Date();
  const from = new Date(now.getTime() - 72 * 3_600_000).toISOString();
  const to = new Date(now.getTime() + 24 * 3_600_000).toISOString();
  const { data: rows } = await supabaseAdmin
    .from("appointments")
    .select("id, company_id, customer_name, customer_phone, service_name, start_time, status, reminder_24h_at, reminder_2h_at, followup_at, noshow_contacted_at")
    .gte("start_time", from)
    .lte("start_time", to)
    .not("customer_phone", "is", null)
    .in("status", ["confirmed", "rescheduled", "completed", "no_show"])
    .limit(BATCH);

  const settingsCache = new Map<string, any>();
  let processed = 0;
  let queued = 0;
  let errors = 0;
  let skipped = 0;

  // Recover only legacy authentication rejections, never an accepted or ambiguous send.
  if (rows?.length) {
    const { data: failures } = await supabaseAdmin.from("audit_logs")
      .select("entity_id, created_at, metadata").in("entity_id", rows.map((row) => row.id))
      .eq("action", "whatsapp.reminder_failed").eq("metadata->>error", "Authentication Error")
      .order("created_at", { ascending: false }).limit(BATCH * 4);
    for (const failure of failures ?? []) {
      const meta = failure.metadata as { kind?: ReminderKind; error?: string; provider_message_id?: unknown } | null;
      const row = rows.find((appointment) => appointment.id === failure.entity_id);
      if (!row || !meta?.kind || !Object.hasOwn(COLUMN, meta.kind)) continue;
      const column = COLUMN[meta.kind];
      const claimedAt = row[column];
      if (!recoverLegacyReminder(claimedAt, { failedAt: failure.created_at, error: meta.error ?? "", providerId: meta.provider_message_id }) || !claimedAt) continue;
      const { data: recovered } = await supabaseAdmin.from("appointments")
        .update({ [column]: null } as never).eq("id", row.id).eq(column, claimedAt).select("id");
      if (recovered?.length) row[column] = null;
    }
  }

  for (const a of rows ?? []) {
    const kind = dueReminder(a, now);
    if (!kind) continue;
    if (!settingsCache.has(a.company_id)) {
      const [{ data: cs }, { data: co }] = await Promise.all([
        supabaseAdmin.from("clinic_settings").select("*").eq("company_id", a.company_id).maybeSingle(),
        supabaseAdmin.from("companies").select("name").eq("id", a.company_id).maybeSingle(),
      ]);
      settingsCache.set(a.company_id, { cs, name: co?.name ?? "العيادة" });
    }
    const { cs, name } = settingsCache.get(a.company_id);
    // Day-before reminder applies to every company; other kinds are clinic-only opt-ins.
    if (cs ? !cs[TOGGLE[kind]] : kind !== "24h") continue;

    // Atomically claim a reminder so concurrent scheduled runs cannot double-send.
    const { data: claimed, error: claimError } = await supabaseAdmin.from("appointments")
      .update({ [COLUMN[kind]]: now.toISOString() } as never).eq("id", a.id).is(COLUMN[kind], null).select("id");
    if (claimError || !claimed?.length) { skipped++; continue; }
    const log = (status: "sent" | "queued" | "failed" | "skipped", error?: string, providerId?: string) =>
      supabaseAdmin.from("audit_logs").insert({
        company_id: a.company_id,
        action: `whatsapp.reminder_${status}`,
        entity: "appointments",
        entity_id: a.id,
        metadata: { kind, customer_name: a.customer_name, customer_phone: a.customer_phone, start_time: a.start_time, error: error ?? null, provider_message_id: providerId ?? null },
      });
    const when = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", { dateStyle: "full", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(a.start_time));
    const instr = ((cs?.pre_visit_instructions ?? {}) as Record<string, string>)[a.service_name ?? ""] ?? null;
    const body = reminderText(kind, { clinic: name, name: a.customer_name, when, service: a.service_name, mapUrl: cs?.map_url, instructions: instr });
    const res = await sendWhatsappAppointment({ companyId: a.company_id, to: String(a.customer_phone), kind, body,
      values: { name: a.customer_name ?? "عميلنا", business: name, when, service: a.service_name ?? "موعد", mapUrl: cs?.map_url ?? "", instructions: instr ?? "" } });
    if (res.ok) {
      if (res.status === "sent") processed++; else queued++;
      await log(res.status ?? "queued", undefined, res.providerId);
    } else {
      errors++;
      // Preflight blocks and explicit delivery rejection sent nothing; retry on the next run.
      // An ambiguous network failure remains claimed to avoid duplicate patient messages.
      if (res.retrySafe) await supabaseAdmin.from("appointments")
        .update({ [COLUMN[kind]]: null } as never).eq("id", a.id).eq(COLUMN[kind], now.toISOString());
      await log("failed", res.error ?? "خطأ", res.providerId);
      await supabaseAdmin.rpc("push_notification", {
        _company_id: a.company_id, _category: "channel", _type: `reminder_failed:${a.id}:${kind}`,
        _title: "تعذر إرسال تذكير موعد", _body: `${a.customer_name ?? a.customer_phone}: ${res.error ?? "خطأ"}`,
        _link: "/dashboard/whatsapp", _severity: "warning",
      });
    }
  }
  return { processed, errors, details: { scanned: rows?.length ?? 0, skipped, queued } };
}
