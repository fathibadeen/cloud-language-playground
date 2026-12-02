import { createHmac, timingSafeEqual } from "crypto";

/**
 * Nabrah (nabrah.ai) External API client — https://api.nabrah.ai/api/ext
 * One project-level API key (NABRAH_API_KEY) authenticates every call;
 * per-company isolation comes from the agent ids stored on ai_agents.
 * Inbound calls also reach us through the agent webhook, authenticated with a
 * per-agent token derived from NABRAH_WEBHOOK_SECRET.
 */
const BASE = "https://api.nabrah.ai/api/ext";

export const SITE = "https://www.sawti-ai.com";

export function nabrahConfigured(): boolean {
  return !!process.env["NABRAH_API_KEY"];
}

export function agentWebhookToken(agentId: string): string {
  const secret = process.env["NABRAH_WEBHOOK_SECRET"];
  if (!secret) throw new Error("nabrah_webhook_secret_missing");
  return createHmac("sha256", secret).update(`nabrah:${agentId}`).digest("hex").slice(0, 40);
}

export function agentWebhookUrl(agentId: string): string {
  return `${SITE}/api/public/webhooks/nabrah?agent=${agentId}&token=${agentWebhookToken(agentId)}`;
}

export function verifyAgentWebhookToken(agentId: string, token: string): boolean {
  try {
    const a = Buffer.from(agentWebhookToken(agentId));
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export class NabrahError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const key = process.env["NABRAH_API_KEY"];
  if (!key) throw new NabrahError("nabrah_not_configured", 503);
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "X-API-Key": key,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { detail?: unknown; message?: unknown };
      detail = String(j.detail ?? j.message ?? detail);
    } catch {
      /* raw text */
    }
    throw new NabrahError(detail || `nabrah_error_${res.status}`, res.status);
  }
  return (text ? JSON.parse(text) : null) as T;
}

/* ---------------- Agents ---------------- */

export type NabrahAgentSummary = {
  agent_id: string;
  name: string;
  created_at?: string;
  last_update?: string;
};

export type NabrahAgentDetail = NabrahAgentSummary & {
  first_sentence?: string | null;
  who_are_you?: string | null;
  goal?: string | null;
  steps?: string | null;
  voice?: string | null;
  languages?: string[];
  language_mode?: string;
  speech_speed?: number;
  start_first?: boolean;
  allow_interruptions?: boolean;
  post_call_callback?: { url?: string } | null;
  post_analysis_callback?: { url?: string } | null;
};

export function listAgents() {
  return call<NabrahAgentSummary[]>("/agent");
}

export function getAgent(agentId: string) {
  return call<NabrahAgentDetail>(`/agent/${agentId}`);
}

export type AgentPayload = {
  name: string;
  start_first?: boolean;
  first_sentence?: string;
  agent_type?: string;
  who_are_you?: string;
  goal?: string;
  steps?: string;
  allow_interruptions?: boolean;
  voice?: string;
  languages?: string[];
  language_mode?: string;
  speech_speed?: number;
  stack?: string;
  support_data?: string;
  post_call_callback?: { url: string; parameters?: unknown[] } | undefined;
  post_analysis_callback?: { url: string; parameters?: unknown[] } | undefined;
};

export function createAgent(payload: AgentPayload) {
  return call<NabrahAgentDetail>("/agent", { method: "POST", body: payload });
}

export function updateAgent(agentId: string, payload: Partial<AgentPayload>) {
  return call<NabrahAgentDetail>(`/agent/${agentId}`, { method: "PUT", body: payload });
}

/* ---------------- Calls ---------------- */

export type NabrahCallSummary = {
  id: string;
  created_at: string;
  call_from: string | null;
  call_to: string | null;
  call_type: string | null;
  status: string;
  duration: number | null;
  call_started_at: string | null;
  call_ended_at: string | null;
  agent_id: string;
  agent_name?: string | null;
  tags?: string[];
};

export type NabrahCallDetail = NabrahCallSummary & {
  recording_file?: string | null;
  transcript?: unknown[];
  analysis_results?: unknown[];
  variables?: Record<string, unknown>;
};

export function searchCalls(body: {
  limit?: number;
  offset?: number;
  created_at_start?: string;
  created_at_end?: string;
}) {
  return call<{ calls: NabrahCallSummary[]; total_count: number }>("/call/search", {
    method: "POST",
    body: { limit: 50, offset: 0, ...body },
  });
}

export function getCall(callId: string) {
  return call<NabrahCallDetail>(`/call/${callId}`);
}

export async function getRecordingLink(callId: string): Promise<string | null> {
  try {
    const res = await call<unknown>(`/call/get-download-link/${callId}`);
    if (typeof res === "string") return res;
    const o = res as Record<string, unknown> | null;
    const v = o?.["url"] ?? o?.["download_link"] ?? o?.["link"] ?? o?.["download_url"];
    return v ? String(v) : null;
  } catch {
    return null;
  }
}

export function makeCall(body: { agent_id: string; call_from: string; call_to: string }) {
  return call<Record<string, unknown>>("/call/make-call", { method: "POST", body });
}

/* ---------------- Knowledge base ---------------- */

export type NabrahKb = { id: string; name: string; key: string; desc?: string | null; document_count?: number };

export function listKnowledgeBases() {
  return call<NabrahKb[]>("/kb");
}

export function createKnowledgeBase(body: { name: string; key: string; desc: string }) {
  return call<NabrahKb>("/kb", { method: "POST", body });
}

export function addTextDocument(knowledgeBaseId: string, text: string) {
  return call<Record<string, unknown>>("/document/text", {
    method: "POST",
    body: { knowledge_base_id: knowledgeBaseId, text },
  });
}

export type NabrahDoc = { id: string; name?: string | null; knowledge_base_id?: string | null };

export async function listKbDocuments(knowledgeBaseId: string): Promise<NabrahDoc[]> {
  const res = (await call<unknown>(`/document?knowledge_base_id=${encodeURIComponent(knowledgeBaseId)}`)) as unknown;
  if (Array.isArray(res)) return res as NabrahDoc[];
  const o = res as { items?: NabrahDoc[]; documents?: NabrahDoc[] } | null;
  return o?.items ?? o?.documents ?? [];
}

export function deleteDocument(documentId: string) {
  return call<unknown>(`/document/${documentId}`, { method: "DELETE" });
}

/* ---------------- SIP inbound numbers ---------------- */

export type NabrahSip = {
  id: string;
  name: string;
  numbers: string;
  allowed_addresses?: string[];
  auth_username?: string;
};

export function listSipInbound() {
  return call<{ items: NabrahSip[] }>("/sip-inbound");
}

export function linkAgentToInbound(agentId: string, inboundId: string) {
  return call<Record<string, unknown>>("/agent-inbound-link", {
    method: "POST",
    body: { agent_id: agentId, inbound_id: inboundId },
  });
}

export function unlinkAgentFromInbound(agentId: string, inboundId: string) {
  return call<Record<string, unknown>>(
    `/agent-inbound-link?agent_id=${encodeURIComponent(agentId)}&inbound_id=${encodeURIComponent(inboundId)}`,
    { method: "DELETE" },
  );
}

/**
 * Legacy guard: older Nabrah API versions rejected agent/document writes
 * POST/PUT /agent -> 405/500 and POST /document/text -> 501. Only knowledge
 * bases can be created. Callers surface this instead of faking success.
 */
export const NABRAH_READ_ONLY = "nabrah_api_read_only";

export function isUnsupported(e: unknown): boolean {
  const s = (e as NabrahError)?.status;
  return s === 405 || s === 500 || s === 501;
}

/** Returns the company's Nabrah knowledge base, creating it when missing. */
export async function ensureCompanyKb(companyId: string, companyName: string): Promise<NabrahKb> {
  // Nabrah keys must match ^[A-Za-z_][A-Za-z0-9_]*$
  const key = `sawti_${companyId.replace(/-/g, "").slice(0, 16)}`;
  const res = (await listKnowledgeBases()) as unknown;
  const list = (Array.isArray(res) ? res : ((res as { items?: NabrahKb[] })?.items ?? [])) as NabrahKb[];
  const found = list.find((k) => k.key === key);
  if (found) return found;
  return createKnowledgeBase({
    name: `${companyName} - Sawti`.slice(0, 80),
    key,
    desc: "Sawti company knowledge",
  });
}

/** Finds or creates the company's Nabrah knowledge base, then uploads text to it. */
export async function pushCompanyKnowledge(companyId: string, companyName: string, text: string) {
  if (!nabrahConfigured() || !text.trim()) return { ok: false as const, reason: "skipped" };
  const kb = await ensureCompanyKb(companyId, companyName);
  try {
    await addTextDocument(kb.id, text.slice(0, 50000));
  } catch (e) {
    if (isUnsupported(e)) return { ok: false as const, reason: NABRAH_READ_ONLY, kbId: kb.id };
    throw e;
  }
  return { ok: true as const, kbId: kb.id };
}



/* ---------------- WhatsApp omnichannel (omni_v2) ---------------- */

export type OmniInboxInput = {
  name: string;
  phone_number: string;
  phone_number_id: string;
  business_account_id: string;
  api_key: string;
  enable_auto_assignment?: boolean;
  webhook_verify_token?: string;
};

export function createWhatsappInbox(input: OmniInboxInput) {
  return call<{ id?: number | string; inbox_id?: number | string }>("/omni_v2/whatsapp/inboxes", {
    method: "POST",
    body: { enable_auto_assignment: true, ...input },
  });
}

export function updateWhatsappInbox(inboxId: string, input: Partial<OmniInboxInput>) {
  return call<unknown>(`/omni_v2/whatsapp/inboxes?inbox_id=${encodeURIComponent(inboxId)}`, {
    method: "PATCH",
    body: input,
  });
}

export function startWhatsappConversation(inboxId: string, body: { contact_id?: number; contact_phone?: string }) {
  return call<unknown>(`/omni_v2/whatsapp?inbox_id=${encodeURIComponent(inboxId)}`, { method: "POST", body });
}

/** https://www.nabrah.ai/en/docs/api-reference/conversations/send-a-message */
export function sendWhatsappMessage(conversationId: number, body: {
  content: string;
  template_params?: { name: string; language: string; processed_params: Record<string, string> };
}) {
  return call<{ id?: number; status?: string }>(`/omni_v2/conversation/conversation/${conversationId}/messages`, {
    method: "POST", body: { ...body, message_type: "outgoing", private: false, content_type: "text", content_attributes: {} },
  });
}

export function getWhatsappMessages(conversationId: number) {
  return call<{ payload?: { id: number; status?: string }[] }>(`/omni_v2/conversation/conversation/${conversationId}/messages`);
}

export function filterWhatsappConversations(inboxId: string, page = 1, filters: unknown[] = []) {
  return call<unknown>(
    `/omni_v2/whatsapp/filter?page=${page}&inbox_id=${encodeURIComponent(inboxId)}`,
    { method: "POST", body: { filters } },
  );
}

export type OmniInbox = Record<string, unknown> & {
  id?: number | string;
  inbox_id?: number | string;
  name?: string;
  phone_number?: string;
  phone_number_id?: string;
  business_account_id?: string;
};

export async function listWhatsappInboxes(): Promise<OmniInbox[]> {
  const res = await call<{ inboxes?: OmniInbox[] } | OmniInbox[]>("/omni_v2/whatsapp/inboxes");
  return Array.isArray(res) ? res : (res?.inboxes ?? []);
}

/** Removes a WhatsApp inbox so the provider's agent stops replying on that number. */
export function deleteWhatsappInbox(inboxId: string) {
  return call<unknown>(`/omni_v2/whatsapp/inboxes?inbox_id=${encodeURIComponent(inboxId)}`, { method: "DELETE" });
}
