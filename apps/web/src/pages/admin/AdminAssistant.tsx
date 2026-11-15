import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../../lib/supabase";
import PaginationBar from "../../components/ui/PaginationBar";

/* ------------------------------------------------------------------ types */

interface ChatTotals {
  conversations: number;
  messages: number;
  user_messages: number;
  leads: number;
  conversion_pct: number;
  avg_latency_ms: number;
  errors: number;
  blocked: number;
  rate_limited: number;
  prompt_tokens: number;
  output_tokens: number;
}
interface ChatMonth {
  requests: number;
  prompt_tokens: number;
  output_tokens: number;
  since: string | null;
}
interface ChatDay {
  day: string;
  conversations: number;
  messages: number;
  leads: number;
}
interface ChatStats {
  totals: ChatTotals;
  month: ChatMonth;
  daily: ChatDay[];
}

interface ChatMessage {
  id: number;
  conversation_id: string;
  role: string;
  content: string;
  created_at: string;
  status: string;
  model: string | null;
  prompt_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  lead_saved: boolean;
}
interface Lead {
  id: string;
  conversation_id: string | null;
  name: string | null;
  email: string;
  phone: string | null;
  event_type: string | null;
  pax: string | null;
  event_date: string | null;
  created_at: string;
}
interface Conversation {
  id: string;
  messages: ChatMessage[]; // oldest first
  lastAt: string;
  firstUser: string;
  hasLead: boolean;
  text: string; // lower-cased haystack for search
}

interface ChatSettings {
  enabled: boolean;
  bot_name: string;
  greeting: string;
  model: string;
  temperature: number;
  extra_instructions: string;
  min_lead_days: number;
  large_event_pax: number;
  large_event_min_days: number;
  log_retention_days: number;
}

/* -------------------------------------------------------------- constants */

const MODELS: { id: string; label: string; blurb: string }[] = [
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", blurb: "Balanced speed, quality and cost. The default." },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite", blurb: "Cheapest and fastest; simpler answers." },
  { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", blurb: "Smartest, but slowest and priciest." },
];

// USD per 1M tokens at Google's paid-tier rates. As of 2026-11-15 — verify at
// https://ai.google.dev/gemini-api/docs/pricing before relying on these.
const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  "gemini-2.5-pro": { input: 1.25, output: 10 },
};

const RANGES = [7, 30, 90] as const;
const CONVO_FETCH_LIMIT = 500;
const PAGE_SIZE = 20;

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "conversations", label: "Conversations" },
  { id: "settings", label: "Settings" },
  { id: "usage", label: "Model & usage" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const card = "bg-white rounded-xl shadow-sm border border-brand-divider p-5";
const inputCls =
  "w-full rounded-lg border border-brand-divider bg-brand-secondary/40 px-3 py-2 font-poppins text-sm text-brand-text focus:outline-none focus:ring-2 focus:ring-brand-primary focus:border-transparent";
const labelCls = "block font-arvo-bold text-brand-text text-sm";
const hintCls = "font-poppins text-xs text-brand-text/55 mt-1 leading-relaxed";

/* ---------------------------------------------------------------- helpers */

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function parseStats(raw: unknown): ChatStats {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const t = (r.totals && typeof r.totals === "object" ? r.totals : {}) as Record<string, unknown>;
  const m = (r.month && typeof r.month === "object" ? r.month : {}) as Record<string, unknown>;
  const daily = Array.isArray(r.daily) ? r.daily : [];
  return {
    totals: {
      conversations: num(t.conversations),
      messages: num(t.messages),
      user_messages: num(t.user_messages),
      leads: num(t.leads),
      conversion_pct: num(t.conversion_pct),
      avg_latency_ms: num(t.avg_latency_ms),
      errors: num(t.errors),
      blocked: num(t.blocked),
      rate_limited: num(t.rate_limited),
      prompt_tokens: num(t.prompt_tokens),
      output_tokens: num(t.output_tokens),
    },
    month: {
      requests: num(m.requests),
      prompt_tokens: num(m.prompt_tokens),
      output_tokens: num(m.output_tokens),
      since: typeof m.since === "string" ? m.since : null,
    },
    daily: daily.map((d) => {
      const x = (d ?? {}) as Record<string, unknown>;
      return {
        day: String(x.day ?? ""),
        conversations: num(x.conversations),
        messages: num(x.messages),
        leads: num(x.leads),
      };
    }),
  };
}

const fmtInt = (n: number) => Math.round(n).toLocaleString("en-US");
const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-PH", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const fmtLatency = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const fmtUsd = (n: number) => `$${n < 0.01 && n > 0 ? "<0.01" : n.toFixed(2)}`;

const Spinner: React.FC = () => (
  <div className="py-16 flex justify-center">
    <div className="w-8 h-8 border-4 border-brand-primary/30 border-t-brand-primary rounded-full animate-spin" />
  </div>
);

const ErrorBox: React.FC<{ message: string }> = ({ message }) => (
  <div
    role="alert"
    className="mb-4 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm font-poppins text-red-700"
  >
    {message}
  </div>
);

/* ------------------------------------------------------------------- page */

const AdminAssistant: React.FC = () => {
  const [tab, setTab] = useState<TabId>("overview");
  const [days, setDays] = useState<number>(30);
  const [stats, setStats] = useState<ChatStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    let cancelled = false;
    setStatsLoading(true);
    void (async () => {
      const { data, error } = await supabase.rpc("chat_admin_stats", { p_days: days });
      if (cancelled) return;
      if (error) setStatsError(error.message);
      else {
        setStats(parseStats(data));
        setStatsError(null);
      }
      setStatsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [days]);

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    let next = i;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    else return;
    e.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  };

  return (
    <div>
      <h1 className="font-arvo-bold text-2xl text-brand-text mb-1">AI Assistant</h1>
      <p className="font-poppins text-sm text-brand-text/60 mb-6">
        Watch how the website chat assistant is doing, read its conversations, and tune how it behaves.
      </p>

      <div
        role="tablist"
        aria-label="AI Assistant sections"
        className="mb-6 flex gap-1 overflow-x-auto border-b border-brand-divider [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el;
            }}
            id={`assistant-tab-${t.id}`}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            aria-controls={`assistant-panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onTabKey(e, i)}
            className={`whitespace-nowrap px-4 py-2.5 font-poppins text-sm border-b-2 -mb-px transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary rounded-t-lg ${
              tab === t.id
                ? "border-brand-primary text-brand-primary font-semibold"
                : "border-transparent text-brand-text/60 hover:text-brand-text"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`assistant-panel-${tab}`}
        aria-labelledby={`assistant-tab-${tab}`}
        tabIndex={0}
        className="focus:outline-none"
      >
        {tab === "overview" && (
          <OverviewTab
            stats={stats}
            loading={statsLoading}
            error={statsError}
            days={days}
            onDays={setDays}
          />
        )}
        {tab === "conversations" && <ConversationsTab />}
        {tab === "settings" && <SettingsTab onModel={setModel} />}
        {tab === "usage" && (
          <UsageTab stats={stats} loading={statsLoading} error={statsError} model={model} onModel={setModel} />
        )}
      </div>
    </div>
  );
};

/* --------------------------------------------------------------- overview */

const Tile: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className={card}>
    <p className="font-poppins text-xs uppercase tracking-wider text-brand-text/50">{label}</p>
    <p className="font-arvo-bold text-3xl text-brand-text mt-1 tabular-nums">{value}</p>
    {sub && <p className="font-poppins text-xs text-brand-text/55 mt-1">{sub}</p>}
  </div>
);

const OverviewTab: React.FC<{
  stats: ChatStats | null;
  loading: boolean;
  error: string | null;
  days: number;
  onDays: (d: number) => void;
}> = ({ stats, loading, error, days, onDays }) => {
  const t = stats?.totals;
  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
        <h2 className="font-arvo-bold text-lg text-brand-text">Last {days} days</h2>
        <div role="group" aria-label="Date range" className="inline-flex rounded-lg border border-brand-divider bg-white p-0.5">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={days === r}
              onClick={() => onDays(r)}
              className={`rounded-md px-3.5 py-1.5 font-poppins text-sm cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary ${
                days === r ? "bg-brand-primary text-white" : "text-brand-text/70 hover:bg-brand-secondary"
              }`}
            >
              {r} days
            </button>
          ))}
        </div>
      </div>

      {error && <ErrorBox message={error} />}
      {loading && !stats ? (
        <Spinner />
      ) : t && stats ? (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={loading}>
          <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
            <Tile label="Conversations" value={fmtInt(t.conversations)} />
            <Tile label="Leads" value={fmtInt(t.leads)} sub={`${t.conversion_pct.toFixed(1)}% conversion`} />
            <Tile label="Messages" value={fmtInt(t.messages)} sub={`${fmtInt(t.user_messages)} from customers`} />
            <Tile label="Avg response time" value={t.avg_latency_ms ? fmtLatency(t.avg_latency_ms) : "n/a"} />
          </div>
          <div className="grid gap-4 grid-cols-3 mt-4">
            <Tile label="Errors" value={fmtInt(t.errors)} />
            <Tile label="Blocked" value={fmtInt(t.blocked)} />
            <Tile label="Rate-limited" value={fmtInt(t.rate_limited)} />
          </div>
          <DailyChart daily={stats.daily} />
        </div>
      ) : null}
    </div>
  );
};

const DailyChart: React.FC<{ daily: ChatDay[] }> = ({ daily }) => {
  const max = Math.max(1, ...daily.map((d) => d.conversations));
  const H = 160;
  // Label roughly 6 days across the axis, whatever the range.
  const every = Math.max(1, Math.ceil(daily.length / 6));
  return (
    <section className={`${card} mt-4`} aria-label="Daily conversations and leads">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
        <h3 className="font-arvo-bold text-base text-brand-text">Daily activity</h3>
        <div className="flex items-center gap-4 font-poppins text-xs text-brand-text/70">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-brand-primary" aria-hidden="true" /> Conversations
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-sm bg-emerald-600" aria-hidden="true" /> Leads
          </span>
        </div>
      </div>
      {daily.length === 0 ? (
        <p className="py-10 text-center font-poppins text-sm text-brand-text/60">No chats in this period yet.</p>
      ) : (
        <div className="flex items-end gap-px sm:gap-1" style={{ height: H + 22 }}>
          {daily.map((d, i) => (
            <div
              key={d.day}
              className="flex-1 min-w-0 flex flex-col items-center justify-end"
              title={`${d.day}: ${d.conversations} conversations, ${d.leads} leads`}
            >
              <div className="flex w-full items-end justify-center gap-px" style={{ height: H }}>
                <div
                  className="w-1/2 max-w-3 rounded-t-sm bg-brand-primary"
                  style={{ height: `${(d.conversations / max) * 100}%`, minHeight: d.conversations ? 2 : 0 }}
                />
                <div
                  className="w-1/2 max-w-3 rounded-t-sm bg-emerald-600"
                  style={{ height: `${(d.leads / max) * 100}%`, minHeight: d.leads ? 2 : 0 }}
                />
              </div>
              <span className="mt-1 h-4 font-poppins text-[10px] text-brand-text/50 whitespace-nowrap">
                {i % every === 0 ? d.day.slice(5) : ""}
              </span>
            </div>
          ))}
        </div>
      )}
      {daily.length > 0 && (
        <details className="mt-3">
          <summary className="font-poppins text-xs text-brand-text/60 cursor-pointer">View as table</summary>
          <div className="mt-2 max-h-60 overflow-auto">
            <table className="w-full text-left font-poppins text-xs">
              <thead>
                <tr className="text-brand-text/60">
                  <th className="py-1 pr-3">Day</th>
                  <th className="py-1 pr-3">Conversations</th>
                  <th className="py-1 pr-3">Messages</th>
                  <th className="py-1">Leads</th>
                </tr>
              </thead>
              <tbody>
                {daily.map((d) => (
                  <tr key={d.day} className="border-t border-brand-divider">
                    <td className="py-1 pr-3">{d.day}</td>
                    <td className="py-1 pr-3 tabular-nums">{d.conversations}</td>
                    <td className="py-1 pr-3 tabular-nums">{d.messages}</td>
                    <td className="py-1 tabular-nums">{d.leads}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
};

/* ----------------------------------------------------------- conversations */

const ConversationsTab: React.FC = () => {
  const [convos, setConvos] = useState<Conversation[]>([]);
  const [leads, setLeads] = useState<Record<string, Lead>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [msgRes, leadRes] = await Promise.all([
        supabase
          .from("chat_messages")
          .select(
            "id, conversation_id, role, content, created_at, status, model, prompt_tokens, output_tokens, latency_ms, lead_saved",
          )
          .order("created_at", { ascending: false })
          .limit(CONVO_FETCH_LIMIT),
        supabase
          .from("quote_requests")
          .select("id, conversation_id, name, email, phone, event_type, pax, event_date, created_at")
          .not("conversation_id", "is", null)
          .order("created_at", { ascending: false })
          .limit(CONVO_FETCH_LIMIT),
      ]);
      if (cancelled) return;
      if (msgRes.error) {
        setError(msgRes.error.message);
        setLoading(false);
        return;
      }
      const leadMap: Record<string, Lead> = {};
      for (const l of (leadRes.data ?? []) as Lead[]) {
        if (l.conversation_id && !leadMap[l.conversation_id]) leadMap[l.conversation_id] = l;
      }
      const byId = new Map<string, ChatMessage[]>();
      for (const m of (msgRes.data ?? []) as ChatMessage[]) {
        const list = byId.get(m.conversation_id) ?? [];
        list.push(m);
        byId.set(m.conversation_id, list);
      }
      const out: Conversation[] = [];
      for (const [id, rows] of byId) {
        const messages = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
        out.push({
          id,
          messages,
          lastAt: messages[messages.length - 1].created_at,
          firstUser: messages.find((m) => m.role === "user")?.content ?? "(no customer message)",
          hasLead: messages.some((m) => m.lead_saved) || Boolean(leadMap[id]),
          text: messages.map((m) => m.content).join("\n").toLowerCase(),
        });
      }
      out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
      setLeads(leadMap);
      setConvos(out);
      setError(null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? convos.filter((c) => c.text.includes(q)) : convos;
  }, [convos, query]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const start = (safePage - 1) * PAGE_SIZE;
  const rows = filtered.slice(start, start + PAGE_SIZE);
  const open = convos.find((c) => c.id === openId) ?? null;

  if (loading) return <Spinner />;

  return (
    <div>
      {error && <ErrorBox message={error} />}
      <div className="mb-4">
        <label htmlFor="assistant-search" className="sr-only">
          Search conversations
        </label>
        <input
          id="assistant-search"
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search what customers and Mia said…"
          className={inputCls}
        />
        <p className={hintCls}>
          Showing conversations from the latest {CONVO_FETCH_LIMIT} messages.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-start">
        <div>
          {filtered.length === 0 ? (
            <div className="bg-white rounded-xl shadow-sm p-12 text-center font-poppins text-brand-text/60">
              {convos.length === 0 ? "No conversations yet." : "No conversations match your search."}
            </div>
          ) : (
            <ul className="space-y-2">
              {rows.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(c.id)}
                    aria-current={openId === c.id}
                    className={`w-full text-left rounded-xl border p-4 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary ${
                      openId === c.id
                        ? "border-brand-primary bg-brand-primary/5"
                        : "border-brand-divider bg-white hover:border-brand-primary/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-poppins text-xs text-brand-text/55">{fmtDateTime(c.lastAt)}</span>
                      <span className="flex items-center gap-2">
                        {c.hasLead && (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-poppins text-[11px] font-semibold text-emerald-800">
                            Lead
                          </span>
                        )}
                        <span className="font-poppins text-xs text-brand-text/55">
                          {c.messages.length} msg{c.messages.length === 1 ? "" : "s"}
                        </span>
                      </span>
                    </div>
                    <p className="mt-1 font-poppins text-sm text-brand-text line-clamp-2 break-words">{c.firstUser}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {filtered.length > PAGE_SIZE && (
            <PaginationBar
              page={safePage}
              pageCount={pageCount}
              onPageChange={setPage}
              rangeStart={start + 1}
              rangeEnd={Math.min(start + PAGE_SIZE, filtered.length)}
              total={filtered.length}
              noun="conversations"
              label="Conversation pages"
            />
          )}
        </div>

        <div className="lg:sticky lg:top-24">
          {open ? (
            <Transcript convo={open} lead={leads[open.id] ?? null} onClose={() => setOpenId(null)} />
          ) : (
            <div className={`${card} text-center font-poppins text-sm text-brand-text/55`}>
              Select a conversation to read the transcript.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const Transcript: React.FC<{ convo: Conversation; lead: Lead | null; onClose: () => void }> = ({
  convo,
  lead,
  onClose,
}) => (
  <section className={card} aria-label="Conversation transcript">
    <div className="flex items-start justify-between gap-3 mb-3">
      <div className="min-w-0">
        <h3 className="font-arvo-bold text-base text-brand-text">Transcript</h3>
        <p className="font-poppins text-xs text-brand-text/55 break-all">{convo.id}</p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close transcript"
        className="shrink-0 h-8 w-8 rounded-full bg-brand-secondary text-brand-text/70 hover:bg-brand-divider cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary"
      >
        <i className="pi pi-times text-xs" aria-hidden="true" />
      </button>
    </div>

    {lead && (
      <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-poppins text-sm text-emerald-900">
        <p className="font-semibold mb-1">Quote request from this chat</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-emerald-800/70">Name</dt>
          <dd>{lead.name || "—"}</dd>
          <dt className="text-emerald-800/70">Email</dt>
          <dd className="break-all">{lead.email}</dd>
          <dt className="text-emerald-800/70">Contact no.</dt>
          <dd>{lead.phone ? <a href={`tel:${lead.phone.replace(/[^\d+]/g, "")}`} className="underline">{lead.phone}</a> : "—"}</dd>
          <dt className="text-emerald-800/70">Event</dt>
          <dd>{lead.event_type || "—"}</dd>
          <dt className="text-emerald-800/70">Guests</dt>
          <dd>{lead.pax || "—"}</dd>
          <dt className="text-emerald-800/70">Event date</dt>
          <dd>{lead.event_date || "—"}</dd>
          <dt className="text-emerald-800/70">Submitted</dt>
          <dd>{fmtDateTime(lead.created_at)}</dd>
        </dl>
      </div>
    )}

    <ol className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
      {convo.messages.map((m) => {
        const isUser = m.role === "user";
        return (
          <li key={m.id} className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}>
            <div
              className={`max-w-[90%] rounded-2xl px-4 py-2.5 font-poppins text-sm whitespace-pre-wrap break-words ${
                isUser
                  ? "bg-brand-primary text-white rounded-br-md"
                  : "bg-brand-secondary text-brand-text rounded-bl-md border border-brand-divider"
              }`}
            >
              {m.content}
            </div>
            <p className="mt-1 font-poppins text-[11px] text-brand-text/50">
              {isUser ? "Customer" : "Assistant"} · {fmtDateTime(m.created_at)}
              {!isUser && m.latency_ms != null && ` · ${fmtLatency(m.latency_ms)}`}
              {!isUser && m.prompt_tokens != null && ` · ${fmtInt(m.prompt_tokens)} in / ${fmtInt(m.output_tokens ?? 0)} out tokens`}
              {!isUser && m.model && ` · ${m.model}`}
              {m.status !== "ok" && (
                <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                  {m.status.replace("_", " ")}
                </span>
              )}
              {m.lead_saved && (
                <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800">
                  lead saved
                </span>
              )}
            </p>
          </li>
        );
      })}
    </ol>
  </section>
);

/* --------------------------------------------------------------- settings */

type SettingsErrors = Partial<Record<keyof ChatSettings, string>>;

const isInt = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

function validate(s: ChatSettings): SettingsErrors {
  const e: SettingsErrors = {};
  if (!s.bot_name.trim()) e.bot_name = "Give the assistant a name.";
  else if (s.bot_name.length > 60) e.bot_name = "Keep the name under 60 characters.";
  if (!s.greeting.trim()) e.greeting = "Write a short greeting.";
  else if (s.greeting.length > 500) e.greeting = "Keep the greeting under 500 characters.";
  if (!MODELS.some((m) => m.id === s.model)) e.model = "Pick one of the listed models.";
  if (!(s.temperature >= 0 && s.temperature <= 1)) e.temperature = "Must be between 0 and 1.";
  if (s.extra_instructions.length > 4000) e.extra_instructions = "Maximum 4000 characters.";
  if (!isInt(s.min_lead_days, 0, 365)) e.min_lead_days = "Whole number from 0 to 365.";
  if (!isInt(s.large_event_pax, 1, 100000)) e.large_event_pax = "Whole number of 1 or more.";
  if (!isInt(s.large_event_min_days, 0, 365)) e.large_event_min_days = "Whole number from 0 to 365.";
  if (!isInt(s.log_retention_days, 7, 365)) e.log_retention_days = "Whole number from 7 to 365.";
  return e;
}

const SETTINGS_COLUMNS =
  "enabled, bot_name, greeting, model, temperature, extra_instructions, min_lead_days, large_event_pax, large_event_min_days, log_retention_days";

const SettingsTab: React.FC<{ onModel: (m: string) => void }> = ({ onModel }) => {
  const [saved, setSaved] = useState<ChatSettings | null>(null);
  const [draft, setDraft] = useState<ChatSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { data, error: err } = await supabase
        .from("chat_settings")
        .select(SETTINGS_COLUMNS)
        .eq("id", 1)
        .single();
      if (cancelled) return;
      if (err) setError(err.message);
      else if (data) {
        setSaved(data);
        setDraft(data);
        onModel(data.model);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [onModel]);

  const errors = useMemo(() => (draft ? validate(draft) : {}), [draft]);
  const invalid = Object.keys(errors).length > 0;
  const dirty = useMemo(
    () => (draft && saved ? JSON.stringify(draft) !== JSON.stringify(saved) : false),
    [draft, saved],
  );

  const set = useCallback(<K extends keyof ChatSettings>(k: K, v: ChatSettings[K]) => {
    setDraft((d) => (d ? { ...d, [k]: v } : d));
    setJustSaved(false);
  }, []);

  const save = async () => {
    if (!draft || invalid) return;
    setSaving(true);
    setError(null);
    const { error: err } = await supabase
      .from("chat_settings")
      .update({ ...draft, updated_at: new Date().toISOString() })
      .eq("id", 1);
    setSaving(false);
    if (err) {
      setError(err.message);
      return;
    }
    setSaved(draft);
    onModel(draft.model);
    setJustSaved(true);
    setTimeout(() => setJustSaved(false), 3000);
  };

  if (loading) return <Spinner />;
  if (!draft) return <ErrorBox message={error ?? "Could not load assistant settings."} />;

  const numField = (k: "min_lead_days" | "large_event_pax" | "large_event_min_days" | "log_retention_days", label: string, hint: string) => (
    <div>
      <label htmlFor={`cs-${k}`} className={labelCls}>
        {label}
      </label>
      <input
        id={`cs-${k}`}
        type="number"
        step={1}
        value={Number.isNaN(draft[k]) ? "" : draft[k]}
        aria-invalid={Boolean(errors[k])}
        onChange={(e) => set(k, e.target.value === "" ? NaN : Number(e.target.value))}
        className={`${inputCls} mt-1 max-w-40 tabular-nums`}
      />
      <p className={hintCls}>{hint}</p>
      {errors[k] && <p className="font-poppins text-xs text-red-600 mt-1">{errors[k]}</p>}
    </div>
  );

  return (
    <div className="max-w-3xl">
      {error && <ErrorBox message={error} />}
      <div className="space-y-5">
        <div className={card}>
          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor="cs-enabled" className={labelCls}>
                Assistant is online
              </label>
              <p className={hintCls}>When off, the chat widget shows a friendly &quot;taking a break&quot; note with contact details.</p>
            </div>
            <button
              id="cs-enabled"
              type="button"
              role="switch"
              aria-checked={draft.enabled}
              onClick={() => set("enabled", !draft.enabled)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary focus-visible:ring-offset-2 ${
                draft.enabled ? "bg-brand-primary" : "bg-brand-divider"
              }`}
            >
              <span
                className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  draft.enabled ? "translate-x-[1.375rem]" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>
        </div>

        <div className={`${card} space-y-5`}>
          <div>
            <label htmlFor="cs-bot_name" className={labelCls}>
              Assistant name
            </label>
            <input
              id="cs-bot_name"
              type="text"
              maxLength={60}
              value={draft.bot_name}
              aria-invalid={Boolean(errors.bot_name)}
              onChange={(e) => set("bot_name", e.target.value)}
              className={`${inputCls} mt-1`}
            />
            {errors.bot_name && <p className="font-poppins text-xs text-red-600 mt-1">{errors.bot_name}</p>}
          </div>
          <div>
            <label htmlFor="cs-greeting" className={labelCls}>
              Greeting
            </label>
            <textarea
              id="cs-greeting"
              rows={2}
              maxLength={500}
              value={draft.greeting}
              aria-invalid={Boolean(errors.greeting)}
              onChange={(e) => set("greeting", e.target.value)}
              className={`${inputCls} mt-1`}
            />
            <p className={hintCls}>The first thing customers see when they open the chat.</p>
            {errors.greeting && <p className="font-poppins text-xs text-red-600 mt-1">{errors.greeting}</p>}
          </div>
        </div>

        <fieldset className={card}>
          <legend className="sr-only">Model</legend>
          <p className={labelCls}>Model</p>
          <div className="mt-3 space-y-2">
            {MODELS.map((m) => (
              <label
                key={m.id}
                className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-brand-primary ${
                  draft.model === m.id ? "border-brand-primary bg-brand-primary/5" : "border-brand-divider hover:border-brand-primary/40"
                }`}
              >
                <input
                  type="radio"
                  name="cs-model"
                  value={m.id}
                  checked={draft.model === m.id}
                  onChange={() => set("model", m.id)}
                  className="mt-1 accent-[#E36A2E]"
                />
                <span>
                  <span className="block font-poppins text-sm font-semibold text-brand-text">{m.label}</span>
                  <span className="block font-poppins text-xs text-brand-text/60">{m.blurb}</span>
                </span>
              </label>
            ))}
          </div>
          {errors.model && <p className="font-poppins text-xs text-red-600 mt-2">{errors.model}</p>}
        </fieldset>

        <div className={card}>
          <label htmlFor="cs-temperature" className={labelCls}>
            Creativity: {draft.temperature.toFixed(2)}
          </label>
          <input
            id="cs-temperature"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={draft.temperature}
            onChange={(e) => set("temperature", Number(e.target.value))}
            className="mt-3 w-full accent-[#E36A2E]"
          />
          <div className="flex justify-between font-poppins text-xs text-brand-text/60">
            <span>Precise</span>
            <span>Creative</span>
          </div>
          <p className={hintCls}>Lower is more consistent and sticks to the facts; higher is more varied and chatty.</p>
        </div>

        <div className={card}>
          <label htmlFor="cs-extra" className={labelCls}>
            Extra instructions
          </label>
          <textarea
            id="cs-extra"
            rows={6}
            value={draft.extra_instructions}
            aria-invalid={Boolean(errors.extra_instructions)}
            onChange={(e) => set("extra_instructions", e.target.value)}
            className={`${inputCls} mt-1`}
          />
          <div className="flex justify-between gap-3">
            <p className={hintCls}>Added to the assistant&apos;s built-in rules, e.g. promos, holiday hours, things to avoid.</p>
            <p
              className={`font-poppins text-xs mt-1 tabular-nums shrink-0 ${
                draft.extra_instructions.length > 4000 ? "text-red-600 font-semibold" : "text-brand-text/55"
              }`}
              aria-live="polite"
            >
              {draft.extra_instructions.length} / 4000
            </p>
          </div>
          {errors.extra_instructions && (
            <p className="font-poppins text-xs text-red-600 mt-1">{errors.extra_instructions}</p>
          )}
        </div>

        <div className={`${card} grid gap-5 sm:grid-cols-2`}>
          {numField("min_lead_days", "Minimum lead time (days)", "How far ahead an event must be booked.")}
          {numField("large_event_pax", "Large event starts at (guests)", "Headcount treated as a large event.")}
          {numField("large_event_min_days", "Large event lead time (days)", "Minimum notice for large events.")}
          {numField("log_retention_days", "Keep chat logs for (days)", "Older conversations are deleted. 7 to 365.")}
        </div>
      </div>

      <div className="mt-5 flex items-center gap-4 flex-wrap">
        <button
          type="button"
          onClick={save}
          disabled={!dirty || invalid || saving}
          className="rounded-lg bg-brand-primary px-5 py-2.5 font-arvo-bold text-sm text-white transition-colors hover:bg-brand-primary/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary focus-visible:ring-offset-2"
        >
          {saving ? "Saving…" : justSaved ? "Saved ✓" : "Save changes"}
        </button>
        <p className="font-poppins text-xs text-brand-text/60">Changes apply within about a minute.</p>
        {invalid && dirty && (
          <p className="font-poppins text-xs text-red-600">Fix the highlighted fields to save.</p>
        )}
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ usage */

const UsageTab: React.FC<{
  stats: ChatStats | null;
  loading: boolean;
  error: string | null;
  model: string | null;
  onModel: (m: string) => void;
}> = ({ stats, loading, error, model, onModel }) => {
  const [modelError, setModelError] = useState<string | null>(null);

  // The model lives in chat_settings; load it if the Settings tab hasn't yet.
  useEffect(() => {
    if (model) return;
    let cancelled = false;
    void (async () => {
      const { data, error: err } = await supabase.from("chat_settings").select("model").eq("id", 1).single();
      if (cancelled) return;
      if (err) setModelError(err.message);
      else if (data) onModel(data.model);
    })();
    return () => {
      cancelled = true;
    };
  }, [model, onModel]);

  const m = stats?.month;
  const price = model ? MODEL_PRICES[model] : undefined;
  const cost = m && price ? (m.prompt_tokens / 1e6) * price.input + (m.output_tokens / 1e6) * price.output : null;
  const modelInfo = MODELS.find((x) => x.id === model);

  return (
    <div className="max-w-3xl space-y-5">
      {(error || modelError) && <ErrorBox message={(error || modelError) as string} />}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className={card}>
          <p className="font-poppins text-xs uppercase tracking-wider text-brand-text/50">Current model</p>
          <p className="font-arvo-bold text-lg text-brand-text mt-1">{modelInfo?.label ?? model ?? "…"}</p>
          <p className="font-poppins text-xs text-brand-text/55 mt-1">Provider: Google Gemini API</p>
        </div>
        <div className={card}>
          <p className="font-poppins text-xs uppercase tracking-wider text-brand-text/50">
            Estimated cost this month
          </p>
          <p className="font-arvo-bold text-lg text-brand-text mt-1 tabular-nums">
            {cost != null ? fmtUsd(cost) : loading ? "…" : "n/a"}
          </p>
          <p className="font-poppins text-xs text-brand-text/55 mt-1">
            Estimate at Google&apos;s paid rates; $0 on the free tier.
          </p>
        </div>
      </div>

      <div className={card}>
        <h3 className="font-arvo-bold text-base text-brand-text mb-3">
          This month{m?.since ? ` (since ${m.since.slice(0, 10)})` : ""}
        </h3>
        {loading && !m ? (
          <Spinner />
        ) : m ? (
          <dl className="grid grid-cols-3 gap-4 font-poppins">
            <div>
              <dt className="text-xs text-brand-text/55">Requests</dt>
              <dd className="font-arvo-bold text-xl tabular-nums">{fmtInt(m.requests)}</dd>
            </div>
            <div>
              <dt className="text-xs text-brand-text/55">Input tokens</dt>
              <dd className="font-arvo-bold text-xl tabular-nums">{fmtInt(m.prompt_tokens)}</dd>
            </div>
            <div>
              <dt className="text-xs text-brand-text/55">Output tokens</dt>
              <dd className="font-arvo-bold text-xl tabular-nums">{fmtInt(m.output_tokens)}</dd>
            </div>
          </dl>
        ) : null}
        {price && (
          <p className="font-poppins text-xs text-brand-text/55 mt-3">
            Rates used: ${price.input.toFixed(2)} per 1M input tokens, ${price.output.toFixed(2)} per 1M output
            tokens (as of Nov 2026).
          </p>
        )}
      </div>

      <div className="rounded-xl border border-brand-primary/30 bg-brand-primary/5 p-5">
        <h3 className="font-arvo-bold text-base text-brand-text mb-2">How Gemini billing works</h3>
        <p className="font-poppins text-sm text-brand-text/80 leading-relaxed">
          Gemini doesn&apos;t use prepaid credits. Free tier = no charge but capped requests per minute/day, daily cap
          resets at midnight US Pacific; if billing is enabled on the Google Cloud project behind the API key, usage
          is pay-as-you-go. Which one applies is set in Google AI Studio — we can&apos;t read it from here.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <a
            href="https://aistudio.google.com/usage"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg bg-brand-primary px-4 py-2 font-arvo-bold text-sm text-white hover:bg-brand-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary focus-visible:ring-offset-2"
          >
            <i className="pi pi-external-link text-xs" aria-hidden="true" />
            Check usage &amp; limits
          </a>
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg border border-brand-primary bg-white px-4 py-2 font-arvo-bold text-sm text-brand-primary hover:bg-brand-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary focus-visible:ring-offset-2"
          >
            <i className="pi pi-key text-xs" aria-hidden="true" />
            Manage API key &amp; billing
          </a>
        </div>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 font-poppins text-sm text-amber-900">
        <strong>Privacy:</strong> On Google&apos;s free tier, prompts may be used to improve Google&apos;s products;
        chats include customer names and emails.
      </div>
    </div>
  );
};

export default AdminAssistant;
