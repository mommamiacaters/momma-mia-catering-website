-- ============================================================================
-- Mia (website chat assistant) admin controls, conversation log and stats.
-- ----------------------------------------------------------------------------
--   * chat_settings            singleton row the owner edits in the admin panel
--                              (on/off, name, greeting, model, tone, lead-time
--                              rules, extra instructions, log retention).
--   * get_chat_public_settings() the three fields the public widget may see.
--   * chat_messages            per-message log written by the `chat` edge function
--                              (service role) and read by admins only.
--   * chat_admin_stats()       dashboard numbers, admin-only.
--
-- Idempotent and safe to replay on an empty database: it creates everything it
-- needs and only reads tables created by earlier migrations (quote_requests,
-- profiles via is_admin(), set_updated_at()). No reference to prod-only rows.
-- ============================================================================

-- ---------- 1. chat_settings (singleton) -------------------------------------
create table if not exists public.chat_settings (
  id                   smallint    primary key default 1 check (id = 1),
  enabled              boolean     not null default true,
  bot_name             text        not null default 'Mia',
  greeting             text        not null default 'Hi! I''m Mia from Momma Mia Catering 👋 Planning an event or ordering food? Tell me a bit about it and I''ll help.',
  model                text        not null default 'gemini-2.5-flash'
                         check (model in ('gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro')),
  temperature          numeric(3,2) not null default 0.60 check (temperature between 0 and 1),
  extra_instructions   text        not null default '' check (char_length(extra_instructions) <= 4000),
  min_lead_days        int         not null default 2,
  large_event_pax      int         not null default 100,
  large_event_min_days int         not null default 7,
  log_retention_days   int         not null default 90 check (log_retention_days between 7 and 365),
  updated_at           timestamptz not null default now()
);

-- WHY a seed row here: the admin UI only ever UPDATEs (the check forbids a
-- second row), and the edge function falls back to defaults if the row is missing.
insert into public.chat_settings (id) values (1) on conflict (id) do nothing;

drop trigger if exists trg_chat_settings_updated_at on public.chat_settings;
create trigger trg_chat_settings_updated_at
  before update on public.chat_settings
  for each row execute function public.set_updated_at();

alter table public.chat_settings enable row level security;

-- WHY no INSERT/DELETE policy: the singleton must never be deleted or duplicated
-- from the browser. Admins read and update; the service role bypasses RLS.
drop policy if exists "admins read chat settings" on public.chat_settings;
create policy "admins read chat settings" on public.chat_settings
  for select to authenticated
  using ((select public.is_admin()));

drop policy if exists "admins update chat settings" on public.chat_settings;
create policy "admins update chat settings" on public.chat_settings
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

revoke all on public.chat_settings from public, anon, authenticated;
grant select, update on public.chat_settings to authenticated;

-- ---------- 2. public subset of the settings ---------------------------------
-- WHY a definer function instead of a public SELECT policy: the table also holds
-- the owner's private prompt notes and model choice, which anon must not read.
create or replace function public.get_chat_public_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'enabled',  s.enabled,
    'bot_name', s.bot_name,
    'greeting', s.greeting
  )
  from public.chat_settings s
  where s.id = 1;
$$;

revoke all on function public.get_chat_public_settings() from public;
grant execute on function public.get_chat_public_settings() to anon, authenticated;

-- ---------- 3. chat_messages (conversation log) ------------------------------
create table if not exists public.chat_messages (
  id              bigint      generated always as identity primary key,
  conversation_id uuid        not null,
  role            text        not null check (role in ('user', 'assistant')),
  content         text        not null,
  created_at      timestamptz not null default now(),
  status          text        not null default 'ok'
                    check (status in ('ok', 'blocked', 'error', 'rate_limited', 'disabled')),
  model           text,
  prompt_tokens   int,
  output_tokens   int,
  latency_ms      int,
  lead_saved      boolean     not null default false,
  ip_hash         text
);

create index if not exists idx_chat_messages_conv_created
  on public.chat_messages (conversation_id, created_at);
create index if not exists idx_chat_messages_created
  on public.chat_messages (created_at desc);

alter table public.chat_messages enable row level security;

-- WHY SELECT-only for admins: the log is evidence, not editable data. Only the
-- edge function (service role, bypasses RLS) writes; retention is its purge.
drop policy if exists "admins read chat messages" on public.chat_messages;
create policy "admins read chat messages" on public.chat_messages
  for select to authenticated
  using ((select public.is_admin()));

revoke all on public.chat_messages from public, anon, authenticated;
grant select on public.chat_messages to authenticated;

-- ---------- 4. admin stats ----------------------------------------------------
-- Day boundaries are Asia/Manila (the business timezone), not UTC, so "today"
-- on the dashboard matches the owner's calendar.
create or replace function public.chat_admin_stats(p_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today      date := (now() at time zone 'Asia/Manila')::date;
  v_from_day   date := (now() at time zone 'Asia/Manila')::date - (greatest(1, least(coalesce(p_days, 30), 365)) - 1);
  v_from       timestamptz;
  v_month_from timestamptz := date_trunc('month', now() at time zone 'Asia/Manila') at time zone 'Asia/Manila';
  v_result     jsonb;
begin
  if not public.is_admin() then
    raise exception 'admin only';
  end if;

  v_from := v_from_day::timestamp at time zone 'Asia/Manila';

  -- STABLE function: no temp tables, so everything is CTEs. `conv` is one row per
  -- conversation seen in range; a lead is a saved quote (flag on any message, or
  -- a quote_requests row carrying the conversation id).
  with msgs as (
    select * from public.chat_messages where created_at >= v_from
  ),
  conv as (
    select m.conversation_id,
           (min(m.created_at) at time zone 'Asia/Manila')::date as first_day,
           (bool_or(m.lead_saved)
             or exists (select 1 from public.quote_requests q where q.conversation_id = m.conversation_id)) as is_lead
      from msgs m
     group by m.conversation_id
  ),
  conv_tot as (
    select count(*) as n, count(*) filter (where is_lead) as leads from conv
  ),
  conv_day as (
    select first_day, count(*) as conversations, count(*) filter (where is_lead) as leads
      from conv group by first_day
  ),
  msg_day as (
    select (created_at at time zone 'Asia/Manila')::date as day, count(*) as messages
      from msgs group by 1
  ),
  days as (
    select g::date as day from generate_series(v_from_day::timestamp, v_today::timestamp, interval '1 day') as g
  )
  select jsonb_build_object(
    'totals', (
      select jsonb_build_object(
        'conversations', (select n from conv_tot),
        'messages',      count(*),
        'user_messages', count(*) filter (where role = 'user'),
        'leads',         (select leads from conv_tot),
        'conversion_pct',
          case when (select n from conv_tot) = 0 then 0
               else round((select leads from conv_tot)::numeric * 100 / (select n from conv_tot), 1) end,
        'avg_latency_ms',
          coalesce(round(avg(latency_ms) filter (where role = 'assistant' and latency_ms is not null))::int, 0),
        'errors',        count(*) filter (where status = 'error'),
        'blocked',       count(*) filter (where status = 'blocked'),
        'rate_limited',  count(*) filter (where status = 'rate_limited'),
        'prompt_tokens', coalesce(sum(prompt_tokens), 0),
        'output_tokens', coalesce(sum(output_tokens), 0)
      ) from msgs
    ),
    -- Gemini quotas are monthly, so the owner watches the calendar month.
    'month', (
      select jsonb_build_object(
        'requests',      count(*) filter (where role = 'assistant'),
        'prompt_tokens', coalesce(sum(prompt_tokens), 0),
        'output_tokens', coalesce(sum(output_tokens), 0),
        'since',         v_month_from
      ) from public.chat_messages where created_at >= v_month_from
    ),
    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'day', d.day,
               'conversations', coalesce(cd.conversations, 0),
               'messages',      coalesce(md.messages, 0),
               'leads',         coalesce(cd.leads, 0)
             ) order by d.day), '[]'::jsonb)
        from days d
        left join conv_day cd on cd.first_day = d.day
        left join msg_day md on md.day = d.day
    )
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.chat_admin_stats(int) from public, anon;
grant execute on function public.chat_admin_stats(int) to authenticated;


-- ============================================================================
-- Contact number on chatbot quote leads (added 2026-11-15 at the owner's request)
-- ----------------------------------------------------------------------------
-- The bot now asks for a phone number as the 7th detail. It is stored on
-- quote_requests, passed through chat_save_quote (new trailing p_phone, default
-- NULL so older chat-function builds keep working), included in the owner email
-- payload, and counts as a material change for the update-notification trigger.
-- Function bodies below are the live definitions with only the phone added.
-- ============================================================================

alter table public.quote_requests add column if not exists phone text;

create or replace function public._quote_notify_post(p_quote quote_requests)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_to     text;
  v_url    text;
  v_secret text;
  v_recent int;
begin
  begin
    select count(*) into v_recent
      from public.quote_requests
     where created_at > now() - interval '1 minute';
    if v_recent > 12 then
      raise warning 'quote-notify: rate cap hit (% in last minute) — skipping email', v_recent;
      return;
    end if;

    select coalesce(nullif(btrim(order_notification_email), ''), 'mommamiacaters@gmail.com')
      into v_to from public.company_profile limit 1;
    if v_to is null or btrim(v_to) = '' then
      return;
    end if;

    select p_url, p_secret into v_url, v_secret from public._notify_config();

    if v_url is null or v_url = '' then
      return;
    end if;
    if v_url !~* '^https?://' then
      raise warning 'quote-notify: order_notify_url not http(s) — skipping (%)', v_url;
      return;
    end if;

    perform net.http_post(
      url := v_url,
      timeout_milliseconds := 10000,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-MM-Auth-Token', coalesce(v_secret, '')
      ),
      body := jsonb_build_object(
        'kind', 'quote_lead',
        'to', v_to,
        'replyTo', p_quote.email,
        'quote', jsonb_build_object(
          'name', p_quote.name,
          'email', p_quote.email,
          'phone', p_quote.phone,
          'eventType', p_quote.event_type,
          'pax', p_quote.pax,
          'eventDate', p_quote.event_date,
          'orderRequest', p_quote.order_request,
          'leadScore', p_quote.lead_score,
          'leadLevel', p_quote.lead_level,
          'leadPriority', p_quote.lead_priority,
          'intents', p_quote.intents,
          'createdAt', p_quote.created_at
        )
      )
    );
  exception
    when others then
      raise warning 'quote-notify swallowed: % (sqlstate %)', sqlerrm, sqlstate;
      return;
  end;
end;
$function$;

drop function if exists public.chat_save_quote(uuid, text, text, text, text, text, text, text, text[], integer, text, text, jsonb);
create or replace function public.chat_save_quote(p_conversation_id uuid, p_ip_hash text, p_name text, p_email text, p_event_type text, p_pax text, p_event_date text, p_order_request text, p_intents text[], p_lead_score integer, p_lead_level text, p_lead_priority text, p_conversation jsonb, p_phone text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inserted boolean;
begin
  if p_conversation_id is null then
    raise exception 'conversation_id required';
  end if;

  if not exists (select 1 from public.quote_requests where conversation_id = p_conversation_id)
     and not public.chat_rate_check('quote-ip:' || coalesce(p_ip_hash, 'unknown'), 5, 86400) then
    return 'rate_limited';
  end if;

  insert into public.quote_requests as q (
    conversation_id, name, email, event_type, pax, event_date, order_request,
    intents, lead_score, lead_level, lead_priority, conversation, phone
  ) values (
    p_conversation_id, nullif(p_name, ''), p_email, nullif(p_event_type, ''),
    nullif(p_pax, ''), nullif(p_event_date, ''), p_order_request,
    coalesce(p_intents, '{}'), coalesce(p_lead_score, 0), p_lead_level, p_lead_priority,
    coalesce(p_conversation, '[]'::jsonb),
    nullif(btrim(coalesce(p_phone, '')), '')
  )
  on conflict (conversation_id) do update set
    name          = coalesce(nullif(excluded.name, ''), q.name),
    email         = excluded.email,
    phone         = coalesce(excluded.phone, q.phone),
    event_type    = coalesce(nullif(excluded.event_type, ''), q.event_type),
    pax           = coalesce(nullif(excluded.pax, ''), q.pax),
    event_date    = coalesce(nullif(excluded.event_date, ''), q.event_date),
    order_request = coalesce(nullif(excluded.order_request, ''), q.order_request),
    intents       = excluded.intents,
    lead_score    = greatest(q.lead_score, excluded.lead_score),
    lead_level    = case when excluded.lead_score >= q.lead_score then excluded.lead_level else q.lead_level end,
    lead_priority = case when excluded.lead_score >= q.lead_score then excluded.lead_priority else q.lead_priority end,
    conversation  = excluded.conversation
  returning (xmax = 0) into v_inserted;

  return case when v_inserted then 'inserted' else 'updated' end;
end;
$function$;

revoke all on function public.chat_save_quote(uuid, text, text, text, text, text, text, text, text[], integer, text, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.chat_save_quote(uuid, text, text, text, text, text, text, text, text[], integer, text, text, jsonb, text)
  to service_role;

drop trigger if exists trg_notify_quote_request_updated on public.quote_requests;
create trigger trg_notify_quote_request_updated
  before update on public.quote_requests
  for each row
  when (
       old.email      is distinct from new.email
    or old.phone      is distinct from new.phone
    or old.event_type is distinct from new.event_type
    or old.pax        is distinct from new.pax
    or old.event_date is distinct from new.event_date
  )
  execute function public.notify_quote_request_updated();
