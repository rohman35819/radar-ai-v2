-- NEXUS multi-division connection layer: registry, orchestrator, scoped shared memory and agent messaging.
-- Applies only to disposable PostgreSQL in CI. Production activation requires BOS approval.
-- Safety invariant: every registered agent is observe/propose only. No agent may merge, deploy,
-- change permissions, read secrets, submit an order, or withdraw in this migration.
begin;

-- 1. Proposed agent registry. Existing approved Division 04 Quant agent remains unchanged.
-- New division identities are proposals; this migration does not grant agent approval.
insert into nexus.agents(division_code,name,version,status,capability_manifest,permission_profile_id,prompt_revision)
values
 ('01','Security & Reliability Agent','1.0.0','proposed',
  '{"read_repository":true,"audit_security":true,"propose_patch":true,"merge_code":false,"change_permissions":false,"read_secrets":false,"deploy":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'division-01-observe-propose-v1','division-01@2026-12-06'),
 ('02','Intelligence & UI/UX Agent','1.0.0','proposed',
  '{"read_repository":true,"ai_research":true,"evaluate_prompt":true,"edit_frontend":true,"propose_patch":true,"change_api_contract":false,"merge_code":false,"read_secrets":false,"deploy":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'division-02-intelligence-ui-observe-v1','division-02@2026-12-06'),
 ('03','Exchange & Trading Systems Agent','1.0.0','proposed',
  '{"read_public_market":true,"read_account_readonly":true,"submit_order":false,"withdraw":false,"change_api_keys":false,"merge_code":false,"read_secrets":false,"deploy":false}'::jsonb,
  'division-03-readonly-v1','division-03@2026-12-06'),
 ('05','QA Testing & DevOps Agent','1.0.0','proposed',
  '{"run_tests":true,"verify_ci":true,"independent_qa":true,"merge_code":false,"approve_release":false,"deploy":false,"read_secrets":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'division-05-qa-observe-v1','division-05@2026-12-06'),
 ('06','Agent Platform Orchestrator Agent','1.0.0','proposed',
  '{"read_queue":true,"enqueue_task":true,"route_task":true,"read_agent_messages":true,"change_runtime_controls":false,"change_permissions":false,"deploy":false,"read_secrets":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'division-06-orchestrator-observe-v1','division-06@2026-12-06'),
 ('07','Knowledge & Memory Agent','1.0.0','proposed',
  '{"read_knowledge":true,"propose_memory":true,"approve_memory":false,"read_cross_division_memory":false,"merge_code":false,"read_secrets":false,"deploy":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'division-07-memory-observe-v1','division-07@2026-12-06'),
 ('08','Procurement & Tools Agent','1.0.0','proposed',
  '{"research_tools":true,"recommend_vendor":true,"activate_paid_service":false,"store_credentials":false,"merge_code":false,"read_secrets":false,"deploy":false,"execute_trade":false,"withdraw":false}'::jsonb,
  'division-08-research-observe-v1','division-08@2026-12-06')
on conflict(division_code,name,version) do nothing;

do $$
begin
 if exists(
   select 1 from nexus.agents
   where capability_manifest->>'merge_code'='true' or capability_manifest->>'deploy'='true'
      or capability_manifest->>'change_permissions'='true' or capability_manifest->>'read_secrets'='true'
      or capability_manifest->>'execute_trade'='true' or capability_manifest->>'withdraw'='true'
      or capability_manifest->>'activate_paid_service'='true'
 ) then raise exception 'registered agent has a forbidden capability'; end if;
 if (select count(distinct division_code) from nexus.agents
   where status='proposed' and division_code in ('01','02','03','05','06','07','08'))<>7 then
   raise exception 'seven new division agents must remain proposed';
 end if;
 if not exists(select 1 from nexus.agents where division_code='04' and status='approved'
   and capability_manifest->>'run_quant_engine'='true') then
   raise exception 'existing approved Quant agent must remain unchanged';
 end if;
end $$;

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
select 'owner','BOS','agent.registered','agent',a.id::text,'success',gen_random_uuid()::text,
 jsonb_build_object('division_code',a.division_code,'name',a.name,'version',a.version,
  'capabilities',a.capability_manifest,'mode','observe_propose_only')
from nexus.agents a
where a.status in ('proposed','approved') and a.division_code ~ '^0[1-8]
  select 1 from nexus.audit_events e
  where e.action='agent.registered' and e.entity_type='agent' and e.entity_id=a.id::text
 );

-- 2. Division-scoped shared memory. Charters are durable project facts, never conversations.
insert into nexus.memory_records
 (owner_subject,memory_type,content,scope,scope_id,sensitivity,approval_status,
  source_ref,source_revision,approved_by,approved_at,verified_at,valid_from,provenance)
select 'project:radar-ai-v2','division_charter',v.content,'division','div-'||v.code,'internal','proposed',
 'nexus://division-charter/'||v.code||'@2026-12-06','2026-12-06',null,null,null,now(),'{"source":"RADAR_AI_MASTER_CONTEXT.md#35"}'::jsonb
from (values
 ('01','Divisi 01 Security & Reliability: audit keamanan, autentikasi, validasi input, rate limit, secrets, storage, backup, pemulihan. Hanya observasi dan proposal; tidak mengubah izin, secret, atau lingkungan produksi.'),
 ('02','Divisi 02 Intelligence & UI/UX: riset AI, prompt, AI Council/Workspace/Command Center, berita, dan evaluasi kualitas output; juga dashboard, halaman, navigasi, responsivitas, dan aksesibilitas. Pertahankan semua menu dan kontrak API yang ada; perubahan API perlu koordinasi direktur.'),
 ('03','Divisi 03 Exchange & Trading Systems: Binance/Bybit read-only, identitas akun, saldo/posisi, permission API key, kontrol risiko. Withdrawal dilarang; live order OFF; jangan minta secret lewat chat.'),
 ('04','Divisi 04 Quant Trading: analisis deterministik publik, formula, sinyal proposal. Tidak ada private account, paper order, live order, atau withdrawal. [Divisi 04 adalah jalur yang sudah terverifikasi.]'),
 ('05','Divisi 05 QA, Testing & DevOps: test, CI, regresi, Hostless build/live, smoke test, rollback. Reviewer independen; jangan menyamakan commit GitHub dengan build atau aplikasi LIVE.'),
 ('06','Divisi 06 Agent Platform & Automation: registry, task queue, worker, scheduler, orkestrasi NEXUS. Observer/propose only; tidak boleh mengubah runtime controls, izin, atau melakukan deploy.'),
 ('07','Divisi 07 Knowledge & Memory Systems: knowledge namespace, memory Records, charter, retrieval. Tidak boleh menyetujui memory sendiri atau membaca memory divisi lain yang confidential.'),
 ('08','Divisi 08 Procurement & Tools: riset tool, alternatif gratis, evaluasi vendor, harga/lisensi. Rekomendasi saja; tidak boleh mengaktifkan layanan berbayar atau menyimpan kredensial.')
) as v(code,content)
where not exists(
 select 1 from nexus.memory_records m
 where m.source_ref='nexus://division-charter/'||v.code||'@2026-12-06'
);

insert into nexus.memory_records
 (owner_subject,memory_type,content,scope,scope_id,sensitivity,approval_status,
  source_ref,source_revision,approved_by,approved_at,verified_at,valid_from,provenance)
select 'project:radar-ai-v2','org_charter',
 'NEXUS menghubungkan 8 divisi (01-08) melalui satu registry, satu task queue, orchestrator Divisi 06, memory scope division:<code> + shared, dan agent_messages. Mode awal observasi/proposal. Tailor semua laporan dengan sapaan BOS. Semua aksi produksi, perubahan izin/secret, pembayaran, deploy berisiko, trading live, dan withdrawal butuh persetujuan BOS. Business rules: AGENTS.md dan RADAR_AI_MASTER_CONTEXT.md section 35.',
 'project','radar-ai-v2','internal','proposed',
 'nexus://org-charter@2026-12-06','2026-12-06',null,null,null,now(),'{"source":"AGENTS.md"}'::jsonb
where not exists(
 select 1 from nexus.memory_records m where m.source_ref='nexus://org-charter@2026-12-06'
);

-- Division memory write path: proposes into nexus.memory_records; approval remains a separate owner gate.
create or replace function public.nexus_division_memory_propose(
 p_owner_subject text,p_division_code text,p_memory_type text,p_content text,
 p_source_ref text,p_source_revision text default null,p_sensitivity text default 'internal'
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_id uuid;
begin
 if p_division_code is null or p_division_code !~ '^0[1-8]$' then raise exception 'invalid division code'; end if;
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 if not exists(select 1 from nexus.agents where division_code=p_division_code and status='approved'
   and capability_manifest->>'propose_memory' is distinct from 'false') then
   raise exception 'division agent not approved for memory proposal';
 end if;
 v_id:=public.nexus_propose_memory('project:radar-ai-v2',p_memory_type,p_content,'division','div-'||p_division_code,
  p_sensitivity,p_source_ref,p_source_revision,'{}'::jsonb,now(),null,null,null);
 return v_id;
end $function$;
revoke all on function public.nexus_division_memory_propose(text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_division_memory_propose(text,text,text,text,text,text,text) to service_role;

-- Division memory read path: only own division + shared scope + project decisions. No cross-division reads.
create or replace function public.nexus_retrieve_division_memory(
 p_owner_subject text,p_division_code text,p_query text default '',p_limit integer default 5
) returns table(id uuid,memory_type text,content text,scope text,scope_id text,sensitivity text,
 source_ref text,source_revision text,verified_at timestamptz,confidence numeric)
language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text;
begin
 if p_division_code is null or p_division_code !~ '^0[1-8]$' then raise exception 'invalid division code'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 return query
 select m.id,m.memory_type,m.content,m.scope,m.scope_id,m.sensitivity,m.source_ref,m.source_revision,m.verified_at,m.confidence
 from nexus.memory_records m
 where m.owner_subject='project:radar-ai-v2'
   and ((m.scope='division' and m.scope_id in ('div-'||p_division_code,'shared'))
     or (m.scope='project' and m.scope_id='radar-ai-v2'))
   and m.approval_status='approved' and m.valid_from<=now()
   and (m.valid_until is null or m.valid_until>now())
   and (m.retention_until is null or m.retention_until>now())
   and m.sensitivity in ('public','internal')
   and (coalesce(p_query,'')='' or to_tsvector('simple',m.content) @@ plainto_tsquery('simple',p_query))
 order by m.verified_at desc nulls last,m.updated_at desc
 limit greatest(1,least(coalesce(p_limit,5),20));
end $function$;
revoke all on function public.nexus_retrieve_division_memory(text,text,text,integer) from public,anon,authenticated;
grant execute on function public.nexus_retrieve_division_memory(text,text,text,integer) to service_role;

-- 3. Agent communication: durable, bounded, auditable handoffs/results/help requests.
create table nexus.agent_messages (
 id uuid primary key default gen_random_uuid(),
 correlation_id text not null check(char_length(correlation_id) between 1 and 128),
 from_agent_id uuid not null references nexus.agents(id) on delete restrict,
 to_agent_id uuid not null references nexus.agents(id) on delete restrict,
 from_division_code text not null check(from_division_code ~ '^0[1-8]$'),
 to_division_code text not null check(to_division_code ~ '^0[1-8]$'),
 task_id uuid not null references nexus.tasks(id) on delete cascade,
 message_type text not null check(message_type in ('handoff','result','help_request','help_response','status')),
 payload jsonb not null default '{}'::jsonb
   check(jsonb_typeof(payload)='object' and octet_length(payload::text)<=16384
     and payload::text !~* '(api[_ -]?key\s*[:=]\s*\S+|password\s*[:=]\s*\S+|secret\s*[:=]\s*\S+|authorization\s*[:=]\s*bearer\s+\S+|private[_ -]?key\s*[:=]\s*\S+|mnemonic\s*[:=]\s*\S+)'),
 status text not null default 'delivered' check(status in ('delivered','acknowledged','rejected')),
 note text,
 created_at timestamptz not null default now(),
 delivered_at timestamptz,
 acknowledged_at timestamptz,
 check(from_agent_id<>to_agent_id),
 check((status<>'delivered')=(acknowledged_at is not null))
);
create index agent_messages_task_idx on nexus.agent_messages(task_id,created_at);
create index agent_messages_inbox_idx on nexus.agent_messages(to_agent_id,status,created_at desc);
create index agent_messages_correlation_idx on nexus.agent_messages(correlation_id,created_at);
alter table nexus.agent_messages enable row level security;
alter table nexus.agent_messages force row level security;
revoke all on table nexus.agent_messages from public,anon,authenticated;
comment on table nexus.agent_messages is 'Agent-to-agent/NEXUS handoffs. No credentials; service-role RPCs only.';

create or replace function public.nexus_agent_message_send(
 p_from_agent_id uuid,p_to_agent_id uuid,p_task_id uuid,p_message_type text,
 p_payload jsonb,p_correlation_id text default null
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_from nexus.agents%rowtype; v_to nexus.agents%rowtype; v_id uuid; v_corr text;
begin
 if p_from_agent_id is null or p_to_agent_id is null or p_from_agent_id=p_to_agent_id then
  raise exception 'invalid message endpoints'; end if;
 if p_message_type is null or p_message_type not in ('handoff','result','help_request','help_response','status') then
  raise exception 'invalid message type'; end if;
 if jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>16384 then
  raise exception 'invalid message payload'; end if;
 select * into v_from from nexus.agents where id=p_from_agent_id and status='approved';
 select * into v_to from nexus.agents where id=p_to_agent_id and status='approved';
 if v_from.id is null or v_to.id is null then raise exception 'message endpoints must be approved agents'; end if;
 if p_task_id is null or not exists(select 1 from nexus.tasks where id=p_task_id) then
  raise exception 'invalid task reference'; end if;
 v_corr:=coalesce(nullif(left(coalesce(p_correlation_id,''),128),''),gen_random_uuid()::text);
 insert into nexus.agent_messages(correlation_id,from_agent_id,to_agent_id,from_division_code,to_division_code,
  task_id,message_type,payload,status,delivered_at)
 values(v_corr,p_from_agent_id,p_to_agent_id,v_from.division_code,v_to.division_code,
  p_task_id,p_message_type,p_payload,'delivered',now()) returning id into v_id;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('agent',v_from.name,'agent.message_sent','agent_message',v_id::text,'success',v_corr,
  jsonb_build_object('from_division',v_from.division_code,'to_division',v_to.division_code,
   'message_type',p_message_type,'task_id',p_task_id));
 return v_id;
end $function$;
revoke all on function public.nexus_agent_message_send(uuid,uuid,uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.nexus_agent_message_send(uuid,uuid,uuid,text,jsonb,text) to service_role;

create or replace function public.nexus_agent_messages(
 p_owner_subject text,p_task_id uuid default null,p_limit integer default 50
) returns table(id uuid,correlation_id text,from_division_code text,to_division_code text,
 message_type text,payload jsonb,status text,task_id uuid,created_at timestamptz)
language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 return query
 select m.id,m.correlation_id,m.from_division_code,m.to_division_code,m.message_type,m.payload,m.status,m.task_id,m.created_at
 from nexus.agent_messages m
 where p_task_id is null or m.task_id=p_task_id
 order by m.created_at desc
 limit greatest(1,least(coalesce(p_limit,50),100));
end $function$;
revoke all on function public.nexus_agent_messages(text,uuid,integer) from public,anon,authenticated;
grant execute on function public.nexus_agent_messages(text,uuid,integer) to service_role;

create or replace function public.nexus_agent_message_ack(
 p_owner_subject text,p_message_id uuid,p_actor_id text,p_status text,p_note text default null
) returns boolean language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_success boolean;
begin
 if p_status not in ('acknowledged','rejected') or p_actor_id is null
   or char_length(p_actor_id) not between 1 and 96 then raise exception 'invalid acknowledgement'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 update nexus.agent_messages set status=p_status,acknowledged_at=now(),note=left(p_note,512)
 where id=p_message_id and status='delivered';
 v_success:=found;
 if v_success then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'agent',left(p_actor_id,96),'agent.message_'||p_status,'agent_message',p_message_id::text,
   case when p_status='acknowledged' then 'success' else 'failure' end,m.correlation_id,
   jsonb_build_object('note',left(coalesce(p_note,''),256))
  from nexus.agent_messages m where m.id=p_message_id;
 end if;
 return v_success;
end $function$;
revoke all on function public.nexus_agent_message_ack(text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_agent_message_ack(text,uuid,text,text,text) to service_role;

create or replace function public.nexus_orchestrator_agent_id()
returns uuid language sql stable security definer set search_path=pg_catalog,nexus as $function$
 select a.id from nexus.agents a where a.division_code='06' and a.status='approved'
 order by a.version desc,a.created_at desc limit 1
$function$;
revoke all on function public.nexus_orchestrator_agent_id() from public,anon,authenticated;
grant execute on function public.nexus_orchestrator_agent_id() to service_role;

-- 4. Orchestrator: deterministic routing matrix (section 35.5) and safe queue dispatch.
create or replace function public.nexus_orchestration_route(p_goal text)
returns table(division_code text,agent_id uuid,agent_name text,task_type text,rationale text,
 confidence text,supporting_divisions text[],owner_approval_required boolean)
language sql stable security definer set search_path=pg_catalog,nexus as $function$
 with input as (select lower(coalesce(p_goal,'')) as g),
 rule as (
  select
   case
    when g ~ '(withdraw|penarikan dana|tarik dana|live trading|order nyata|api key|secret|kunci api|kredensial|deploy produksi|production deploy|pembayaran|bayar|paid|langganan berbayar)' then '06'
    when g ~ '(keamanan|security|autorisasi|otorisasi|autentikasi|authentication|rate limit|abuse|backup|pemulihan|ero fs|data_dir|audit keamanan)' then '01'
    when g ~ '(exchange|binance|bybit|saldo|balance|posisi|position|akun|account|testnet|api key exchange)' then '03'
    when g ~ '(ai council|ai workspace|command center|prompt|model ai|berita|news|intelijen|riset data)' then '02'
    when g ~ '(quant|formula|backtest|sinyal|signal|analisa|analisis|market research)' then '04'
    when g ~ '(tampilan|dashboard|sidebar|halaman|menu|tombol|mobile|desktop|css|frontend|layout|warna|aksesibilitas|ui/ux)' then '02'
    when g ~ '(test|testing|qa|ci|build|deploy|hostless|regresi|smoke|rilis|release|rollback)' then '05'
    when g ~ '(memory|memori|knowledge|pengetahuan|dokumen|charter|shared memory|catatan proyek)' then '07'
    when g ~ '(procurement|pengadaan|vendor|tool|tools|harga|pricing|lisensi|license|alternatif gratis)' then '08'
    else '06'
   end as division_code,
   case
    when g ~ '(withdraw|penarikan dana|tarik dana|live trading|order nyata|api key|secret|kunci api|kredensial|deploy produksi|production deploy|pembayaran|bayar|paid|langganan berbayar)' then true
    else false
   end as owner_approval_required,
   case
    when g ~ '(keamanan|security|autorisasi|otorisasi|autentikasi|authentication|rate limit|abuse|backup|pemulihan|ero fs|data_dir|audit keamanan|exchange|binance|bybit|saldo|balance|posisi|position|akun|account|testnet|ai council|ai workspace|command center|prompt|model ai|berita|news|intelijen|riset data|quant|formula|backtest|sinyal|signal|analisa|analisis|market research|tampilan|dashboard|sidebar|halaman|menu|tombol|mobile|desktop|css|frontend|layout|warna|aksesibilitas|ui/ux|test|testing|qa|ci|build|deploy|hostless|regresi|smoke|rilis|release|rollback|memory|memori|knowledge|pengetahuan|dokumen|charter|shared memory|catatan proyek|procurement|pengadaan|vendor|tool|tools|harga|pricing|lisensi|license|alternatif gratis)' then 'high'
    else 'low'
   end as confidence,
   g
  from input
 ),
 mapped as (
  select r.division_code,r.owner_approval_required,r.confidence,r.g,
   case
    when r.division_code='04' and r.g ~ '(quant|formula|backtest|sinyal|signal)' then 'quant.analyze'
    when r.division_code='08' then 'division.research'
    when r.division_code='06' then 'orchestration.handoff'
    else 'division.audit'
   end as task_type,
   case r.division_code
    when '01' then array['05','06'] when '02' then array['05'] when '03' then array['01','05']
    when '04' then array['07','05'] when '05' then array['06'] when '06' then array['05','07']
    when '07' then array['06','05'] else array['01','05']
   end as supporting_divisions,
   case r.division_code
    when '01' then 'Divisi 01 Security & Reliability: aturan keamanan/autentikasi/secret. Observasi + proposal patch minimal.'
    when '02' then 'Divisi 02 Intelligence & UI/UX: riset/prompt/berita dan perubahan tampilan tanpa merusak menu dan kontrak API lama.'
    when '03' then 'Divisi 03 Exchange & Trading Systems: read-only, no order, no withdrawal, no secret in chat.'
    when '04' then 'Divisi 04 Quant Trading: analisis deterministik publik; proposal sinyal, bukan order.'
    when '05' then 'Divisi 05 QA/Testing/DevOps: bukti tes/CI/LIVE terpisah; review independen.'
    when '06' then 'Divisi 06 Agent Platform: koordinasi NEXUS, queue, worker, dan agen lain.'
    when '07' then 'Divisi 07 Knowledge & Memory: charter/memory terarah, tanpa mencampur divisi lain.'
    else 'Divisi 08 Procurement & Tools: riset tool gratis; rekomendasi, bukan aktivasi berbayar.'
   end as rationale
  from rule r
 )
 select m.division_code,a.id,a.name,m.task_type,m.rationale,m.confidence,m.supporting_divisions,m.owner_approval_required
 from mapped m
 left join lateral (
  select ag.id,ag.name from nexus.agents ag
  where ag.division_code=m.division_code and ag.status='approved'
  order by ag.version desc,ag.created_at desc limit 1
 ) a on true
$function$;
revoke all on function public.nexus_orchestration_route(text) from public,anon,authenticated;
grant execute on function public.nexus_orchestration_route(text) to service_role;

create or replace function public.nexus_orchestrate(
 p_owner_subject text,p_goal text,p_priority smallint default 0,p_correlation_id text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_route record; v_task_id uuid; v_msg_id uuid;
 v_key text; v_bucket bigint; v_corr text; v_orchestrator uuid;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 if p_goal is null or char_length(trim(p_goal))<3 or char_length(p_goal)>4000 then raise exception 'invalid goal'; end if;
 select * into v_route from public.nexus_orchestration_route(p_goal) limit 1;
 if not found then
  return jsonb_build_object('status','NO_APPROVED_AGENT','goal',left(p_goal,500),
   'note','No route could be resolved; nothing was dispatched.');
 end if;
 if v_route.agent_id is null then
  return jsonb_build_object('status','NO_APPROVED_AGENT','goal',left(p_goal,500),
   'note','No approved agent could be resolved; nothing was dispatched.');
 end if;
 if v_route.owner_approval_required then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('service','nexus-orchestrator','orchestration.blocked','agent',v_route.agent_id::text,'denied',
   coalesce(nullif(p_correlation_id,''),gen_random_uuid()::text),
   jsonb_build_object('division_code',v_route.division_code,'reason','owner_approval_required','goal',left(p_goal,500)));
  return jsonb_build_object('status','BLOCKED_OWNER_APPROVAL_REQUIRED',
   'division_code',v_route.division_code,'agent_name',v_route.agent_name,
   'note','NOT DISPATCHED. High-risk action requires explicit BOS approval.');
 end if;
 v_bucket:=floor(extract(epoch from clock_timestamp())/300)::bigint;
 v_key:='orchestrate-'||md5(p_owner_subject||'|'||v_route.division_code||'|'||v_route.task_type||'|'||p_goal||'|'||v_bucket);
 v_task_id:=public.nexus_enqueue_task(v_route.task_type,p_owner_subject,v_key,
  jsonb_build_object('division_code',v_route.division_code,'goal',left(p_goal,2000),
   'rationale',v_route.rationale,'confidence',v_route.confidence,
   'supporting_divisions',v_route.supporting_divisions,'orchestrated_by','nexus')::text,
  (greatest(-100,least(100,coalesce(p_priority,0))))::smallint);
 v_corr:=coalesce(nullif(left(coalesce(p_correlation_id,''),128),''),gen_random_uuid()::text);
 v_orchestrator:=public.nexus_orchestrator_agent_id();
 if v_orchestrator is not null and v_orchestrator<>v_route.agent_id then
  v_msg_id:=public.nexus_agent_message_send(v_orchestrator,v_route.agent_id,v_task_id,'handoff',
   jsonb_build_object('goal',left(p_goal,2000),'rationale',v_route.rationale,
    'acceptance','observe/propose only; tests and evidence required; no merge/deploy/trade'),v_corr);
 end if;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('service','nexus-orchestrator','orchestration.routed','task',v_task_id::text,'success',v_corr,
  jsonb_build_object('division_code',v_route.division_code,'agent_name',v_route.agent_name,
   'task_type',v_route.task_type,'confidence',v_route.confidence,'message_id',v_msg_id));
 return jsonb_build_object('status','ROUTED','task_id',v_task_id,'division_code',v_route.division_code,
  'agent_id',v_route.agent_id,'agent_name',v_route.agent_name,'task_type',v_route.task_type,
  'rationale',v_route.rationale,'confidence',v_route.confidence,
  'supporting_divisions',v_route.supporting_divisions,'message_id',v_msg_id,'correlation_id',v_corr,
  'owner_approval_required',false,'execution_mode','OBSERVE_PROPOSE_ONLY',
  'note','Task queued and handoff recorded; specialist implementation and QA remain human/division work.');
end $function$;
revoke all on function public.nexus_orchestrate(text,text,smallint,text) from public,anon,authenticated;
grant execute on function public.nexus_orchestrate(text,text,smallint,text) to service_role;

create or replace function public.nexus_orchestration_report(
 p_owner_subject text,p_task_id uuid
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_task jsonb; v_messages jsonb; v_agents jsonb;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select jsonb_build_object('id',t.id,'task_type',t.task_type,'status',t.status,'priority',t.priority,
  'autonomy_stage',t.autonomy_stage,'assigned_agent_id',t.assigned_agent_id,
  'input_ref',t.input_ref,'output_ref',t.output_ref,'attempt_count',t.attempt_count,
  'created_at',t.created_at,'updated_at',t.updated_at) into v_task
 from nexus.tasks t where t.id=p_task_id;
 if v_task is null then return jsonb_build_object('status','TASK_NOT_FOUND'); end if;
 select coalesce(jsonb_agg(jsonb_build_object('from_division',m.from_division_code,
  'to_division',m.to_division_code,'type',m.message_type,'payload',m.payload,'status',m.status,
  'created_at',m.created_at) order by m.created_at),'[]'::jsonb) into v_messages
 from nexus.agent_messages m where m.task_id=p_task_id;
 select coalesce(jsonb_agg(jsonb_build_object('division_code',a.division_code,'name',a.name,
  'status',a.status,'version',a.version) order by a.division_code),'[]'::jsonb) into v_agents
 from nexus.agents a where a.status='approved' and a.division_code ~ '^0[1-8]$';
 return jsonb_build_object('status','REPORT','task',v_task,'messages',v_messages,'registered_agents',v_agents,
  'execution_mode','OBSERVE_PROPOSE_ONLY');
end $function$;
revoke all on function public.nexus_orchestration_report(text,uuid) from public,anon,authenticated;
grant execute on function public.nexus_orchestration_report(text,uuid) to service_role;

-- Forward a queued task to another approved division agent (agent communication through the queue).
create or replace function public.nexus_task_forward(
 p_owner_subject text,p_task_id uuid,p_to_agent_id uuid,p_reason text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_task nexus.tasks%rowtype; v_to nexus.agents%rowtype;
 v_from uuid; v_msg uuid;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select * into v_task from nexus.tasks where id=p_task_id for update;
 if not found then return jsonb_build_object('status','TASK_NOT_FOUND'); end if;
 if v_task.status<>'queued' then return jsonb_build_object('status','TASK_NOT_QUEUED','task_status',v_task.status); end if;
 select * into v_to from nexus.agents where id=p_to_agent_id and status='approved';
 if v_to.id is null then raise exception 'target agent not approved'; end if;
 if v_to.capability_manifest->>'merge_code'='true' or v_to.capability_manifest->>'deploy'='true'
   or v_to.capability_manifest->>'execute_trade'='true' or v_to.capability_manifest->>'withdraw'='true' then
  raise exception 'target agent is not observe/propose only';
 end if;
 v_from:=coalesce(v_task.assigned_agent_id,public.nexus_orchestrator_agent_id());
 update nexus.tasks set assigned_agent_id=p_to_agent_id,updated_at=now() where id=p_task_id;
 if v_from is not null and v_from<>p_to_agent_id then
  v_msg:=public.nexus_agent_message_send(v_from,p_to_agent_id,p_task_id,'handoff',
   jsonb_build_object('reason',left(coalesce(p_reason,'queue reassignment by NEXUS'),1000),
    'task_type',v_task.task_type,'mode','observe_propose_only'),gen_random_uuid()::text);
 end if;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('owner',left(p_owner_subject,96),'task.forwarded','task',p_task_id::text,'success',gen_random_uuid()::text,
  jsonb_build_object('to_agent_id',p_to_agent_id,'division_code',v_to.division_code,'message_id',v_msg));
 return jsonb_build_object('status','FORWARDED','task_id',p_task_id,'to_agent_id',p_to_agent_id,
  'division_code',v_to.division_code,'message_id',v_msg);
end $function$;
revoke all on function public.nexus_task_forward(text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.nexus_task_forward(text,uuid,uuid,text) to service_role;

-- 5. Extend queue admission and claim gates for the three orchestration task types.
--    The quant.analyze branch is preserved verbatim; no trading permission is added.
create or replace function public.nexus_enqueue_task(
 p_task_type text,p_requested_by text,p_idempotency_key text,p_input_ref text default null,p_priority smallint default 0
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_id uuid; v_agent_id uuid; v_division text; v_orchestrated boolean := false;
begin
 if p_task_type not in ('knowledge.ingest','system.healthcheck','quant.analyze',
   'division.audit','division.research','orchestration.handoff') then raise exception 'task type not allowlisted'; end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type='quant.analyze' then
  select id into v_agent_id from nexus.agents where division_code='04' and name='Quant Trading Agent'
   and version='1.0.0' and status='approved' and capability_manifest->>'read_public_market'='true'
   and capability_manifest->>'run_quant_engine'='true' and capability_manifest->>'execute_trade'='false'
   and capability_manifest->>'withdraw'='false' limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_input_ref is null or octet_length(p_input_ref)>2048 then raise exception 'quant input required or too large'; end if;
 elsif p_task_type in ('division.audit','division.research','orchestration.handoff') then
  v_orchestrated:=true;
  if p_input_ref is null or jsonb_typeof(p_input_ref::jsonb) is distinct from 'object'
   or octet_length(p_input_ref)>4096 then raise exception 'orchestration input required or too large'; end if;
  v_division:=p_input_ref::jsonb->>'division_code';
  if v_division is null or v_division !~ '^0[1-8]$' then raise exception 'invalid division code'; end if;
  select id into v_agent_id from nexus.agents a where a.division_code=v_division and a.status='approved'
   and a.capability_manifest->>'merge_code' is distinct from 'true'
   and a.capability_manifest->>'deploy' is distinct from 'true'
   and a.capability_manifest->>'change_permissions' is distinct from 'true'
   and a.capability_manifest->>'read_secrets' is distinct from 'true'
   and a.capability_manifest->>'execute_trade' is distinct from 'true'
   and a.capability_manifest->>'withdraw' is distinct from 'true'
  order by a.version desc,a.created_at desc limit 1;
  if v_agent_id is null then raise exception 'division agent not approved or unsafe'; end if;
 end if;
 insert into nexus.tasks as existing(task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,
  input_ref,priority,max_attempts,deadline_at)
 values(p_task_type,p_requested_by,v_agent_id,
  case when p_task_type='quant.analyze' or v_orchestrated then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type='quant.analyze' then 3 else 1 end,
  case when p_task_type='quant.analyze' then now()+interval '15 minutes'
       when v_orchestrated then now()+interval '30 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end $function$;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role;

create or replace function public.nexus_claim_task(p_worker text,p_lease_seconds integer default 90)
returns setof nexus.tasks language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype; v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer)
    else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,
    'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
 end loop;
 update nexus.tasks set status='dead_letter',output_ref='task_deadline_expired',lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status='queued' and deadline_at is not null and deadline_at<=clock_timestamp();
 get diagnostics v_active=row_count;
 if v_active>0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.deadline_expired','task',null,'failure',gen_random_uuid()::text,jsonb_build_object('count',v_active));
 end if;
 select count(*) into v_active from nexus.tasks where status in ('claimed','running') and lease_expires_at>clock_timestamp();
 if v_active>=v_controls.max_concurrency then return; end if;
 with picked as (
  select t.id from nexus.tasks t where t.status='queued' and t.available_at<=clock_timestamp()
   and t.attempt_count<t.max_attempts and (t.deadline_at is null or t.deadline_at>clock_timestamp())
   and (
    (v_controls.autonomy_stage=0 and t.task_type='system.healthcheck' and t.autonomy_stage='observe')
    or (v_controls.autonomy_stage=1 and (
     (t.task_type in ('system.healthcheck','knowledge.ingest') and t.autonomy_stage in ('observe','propose'))
     or (t.task_type='quant.analyze' and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved' and a.division_code='04'
       and a.capability_manifest->>'read_public_market'='true' and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false' and a.capability_manifest->>'withdraw'='false'
     ))
     or (t.task_type in ('division.audit','division.research','orchestration.handoff') and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved'
       and a.division_code ~ '^0[1-8]$'
       and a.capability_manifest->>'merge_code' is distinct from 'true'
       and a.capability_manifest->>'deploy' is distinct from 'true'
       and a.capability_manifest->>'change_permissions' is distinct from 'true'
       and a.capability_manifest->>'read_secrets' is distinct from 'true'
       and a.capability_manifest->>'execute_trade' is distinct from 'true'
       and a.capability_manifest->>'withdraw' is distinct from 'true'
     ))
    ))
   )
  order by t.priority desc,t.available_at,t.created_at for update skip locked limit 1
 ), claimed as (
  update nexus.tasks t set status='claimed',lease_owner=left(p_worker,128),
   lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
   fencing_token=t.fencing_token+1,attempt_count=t.attempt_count+1,updated_at=clock_timestamp()
  from picked where t.id=picked.id returning t.*
 ), audited as (
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'worker',left(p_worker,128),'task.claim','task',c.id::text,'success',gen_random_uuid()::text,
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,
    'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end $function$;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values('owner','BOS','nexus.multi_division_enabled','platform','2026-12-06','success',gen_random_uuid()::text,
 '{"divisions":8,"registry":"nexus.agents","orchestrator":"division-06","memory":"division+shared","communication":"nexus.agent_messages","mode":"observe_propose_only","live_trading":false,"withdrawal":false}'::jsonb);

commit;

 and not exists(
  select 1 from nexus.audit_events e
  where e.action='agent.registered' and e.entity_type='agent' and e.entity_id=a.id::text
 );

-- 2. Division-scoped shared memory. Charters are durable project facts, never conversations.
insert into nexus.memory_records
 (owner_subject,memory_type,content,scope,scope_id,sensitivity,approval_status,
  source_ref,source_revision,approved_by,approved_at,verified_at,valid_from,provenance)
select 'project:radar-ai-v2','division_charter',v.content,'division','div-'||v.code,'internal','proposed',
 'nexus://division-charter/'||v.code||'@2026-12-06','2026-12-06',null,null,null,now(),'{"source":"RADAR_AI_MASTER_CONTEXT.md#35"}'::jsonb
from (values
 ('01','Divisi 01 Security & Reliability: audit keamanan, autentikasi, validasi input, rate limit, secrets, storage, backup, pemulihan. Hanya observasi dan proposal; tidak mengubah izin, secret, atau lingkungan produksi.'),
 ('02','Divisi 02 Intelligence & UI/UX: riset AI, prompt, AI Council/Workspace/Command Center, berita, dan evaluasi kualitas output; juga dashboard, halaman, navigasi, responsivitas, dan aksesibilitas. Pertahankan semua menu dan kontrak API yang ada; perubahan API perlu koordinasi direktur.'),
 ('03','Divisi 03 Exchange & Trading Systems: Binance/Bybit read-only, identitas akun, saldo/posisi, permission API key, kontrol risiko. Withdrawal dilarang; live order OFF; jangan minta secret lewat chat.'),
 ('04','Divisi 04 Quant Trading: analisis deterministik publik, formula, sinyal proposal. Tidak ada private account, paper order, live order, atau withdrawal. [Divisi 04 adalah jalur yang sudah terverifikasi.]'),
 ('05','Divisi 05 QA, Testing & DevOps: test, CI, regresi, Hostless build/live, smoke test, rollback. Reviewer independen; jangan menyamakan commit GitHub dengan build atau aplikasi LIVE.'),
 ('06','Divisi 06 Agent Platform & Automation: registry, task queue, worker, scheduler, orkestrasi NEXUS. Observer/propose only; tidak boleh mengubah runtime controls, izin, atau melakukan deploy.'),
 ('07','Divisi 07 Knowledge & Memory Systems: knowledge namespace, memory Records, charter, retrieval. Tidak boleh menyetujui memory sendiri atau membaca memory divisi lain yang confidential.'),
 ('08','Divisi 08 Procurement & Tools: riset tool, alternatif gratis, evaluasi vendor, harga/lisensi. Rekomendasi saja; tidak boleh mengaktifkan layanan berbayar atau menyimpan kredensial.')
) as v(code,content)
where not exists(
 select 1 from nexus.memory_records m
 where m.source_ref='nexus://division-charter/'||v.code||'@2026-12-06'
);

insert into nexus.memory_records
 (owner_subject,memory_type,content,scope,scope_id,sensitivity,approval_status,
  source_ref,source_revision,approved_by,approved_at,verified_at,valid_from,provenance)
select 'project:radar-ai-v2','org_charter',
 'NEXUS menghubungkan 8 divisi (01-08) melalui satu registry, satu task queue, orchestrator Divisi 06, memory scope division:<code> + shared, dan agent_messages. Mode awal observasi/proposal. Tailor semua laporan dengan sapaan BOS. Semua aksi produksi, perubahan izin/secret, pembayaran, deploy berisiko, trading live, dan withdrawal butuh persetujuan BOS. Business rules: AGENTS.md dan RADAR_AI_MASTER_CONTEXT.md section 35.',
 'project','radar-ai-v2','internal','proposed',
 'nexus://org-charter@2026-12-06','2026-12-06',null,null,null,now(),'{"source":"AGENTS.md"}'::jsonb
where not exists(
 select 1 from nexus.memory_records m where m.source_ref='nexus://org-charter@2026-12-06'
);

-- Division memory write path: proposes into nexus.memory_records; approval remains a separate owner gate.
create or replace function public.nexus_division_memory_propose(
 p_owner_subject text,p_division_code text,p_memory_type text,p_content text,
 p_source_ref text,p_source_revision text default null,p_sensitivity text default 'internal'
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_id uuid;
begin
 if p_division_code is null or p_division_code !~ '^0[1-8]$' then raise exception 'invalid division code'; end if;
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 if not exists(select 1 from nexus.agents where division_code=p_division_code and status='approved'
   and capability_manifest->>'propose_memory' is distinct from 'false') then
   raise exception 'division agent not approved for memory proposal';
 end if;
 v_id:=public.nexus_propose_memory('project:radar-ai-v2',p_memory_type,p_content,'division','div-'||p_division_code,
  p_sensitivity,p_source_ref,p_source_revision,'{}'::jsonb,now(),null,null,null);
 return v_id;
end $function$;
revoke all on function public.nexus_division_memory_propose(text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_division_memory_propose(text,text,text,text,text,text,text) to service_role;

-- Division memory read path: only own division + shared scope + project decisions. No cross-division reads.
create or replace function public.nexus_retrieve_division_memory(
 p_owner_subject text,p_division_code text,p_query text default '',p_limit integer default 5
) returns table(id uuid,memory_type text,content text,scope text,scope_id text,sensitivity text,
 source_ref text,source_revision text,verified_at timestamptz,confidence numeric)
language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text;
begin
 if p_division_code is null or p_division_code !~ '^0[1-8]$' then raise exception 'invalid division code'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 return query
 select m.id,m.memory_type,m.content,m.scope,m.scope_id,m.sensitivity,m.source_ref,m.source_revision,m.verified_at,m.confidence
 from nexus.memory_records m
 where m.owner_subject='project:radar-ai-v2'
   and ((m.scope='division' and m.scope_id in ('div-'||p_division_code,'shared'))
     or (m.scope='project' and m.scope_id='radar-ai-v2'))
   and m.approval_status='approved' and m.valid_from<=now()
   and (m.valid_until is null or m.valid_until>now())
   and (m.retention_until is null or m.retention_until>now())
   and m.sensitivity in ('public','internal')
   and (coalesce(p_query,'')='' or to_tsvector('simple',m.content) @@ plainto_tsquery('simple',p_query))
 order by m.verified_at desc nulls last,m.updated_at desc
 limit greatest(1,least(coalesce(p_limit,5),20));
end $function$;
revoke all on function public.nexus_retrieve_division_memory(text,text,text,integer) from public,anon,authenticated;
grant execute on function public.nexus_retrieve_division_memory(text,text,text,integer) to service_role;

-- 3. Agent communication: durable, bounded, auditable handoffs/results/help requests.
create table nexus.agent_messages (
 id uuid primary key default gen_random_uuid(),
 correlation_id text not null check(char_length(correlation_id) between 1 and 128),
 from_agent_id uuid not null references nexus.agents(id) on delete restrict,
 to_agent_id uuid not null references nexus.agents(id) on delete restrict,
 from_division_code text not null check(from_division_code ~ '^0[1-8]$'),
 to_division_code text not null check(to_division_code ~ '^0[1-8]$'),
 task_id uuid not null references nexus.tasks(id) on delete cascade,
 message_type text not null check(message_type in ('handoff','result','help_request','help_response','status')),
 payload jsonb not null default '{}'::jsonb
   check(jsonb_typeof(payload)='object' and octet_length(payload::text)<=16384
     and payload::text !~* '(api[_ -]?key\s*[:=]\s*\S+|password\s*[:=]\s*\S+|secret\s*[:=]\s*\S+|authorization\s*[:=]\s*bearer\s+\S+|private[_ -]?key\s*[:=]\s*\S+|mnemonic\s*[:=]\s*\S+)'),
 status text not null default 'delivered' check(status in ('delivered','acknowledged','rejected')),
 note text,
 created_at timestamptz not null default now(),
 delivered_at timestamptz,
 acknowledged_at timestamptz,
 check(from_agent_id<>to_agent_id),
 check((status<>'delivered')=(acknowledged_at is not null))
);
create index agent_messages_task_idx on nexus.agent_messages(task_id,created_at);
create index agent_messages_inbox_idx on nexus.agent_messages(to_agent_id,status,created_at desc);
create index agent_messages_correlation_idx on nexus.agent_messages(correlation_id,created_at);
alter table nexus.agent_messages enable row level security;
alter table nexus.agent_messages force row level security;
revoke all on table nexus.agent_messages from public,anon,authenticated;
comment on table nexus.agent_messages is 'Agent-to-agent/NEXUS handoffs. No credentials; service-role RPCs only.';

create or replace function public.nexus_agent_message_send(
 p_from_agent_id uuid,p_to_agent_id uuid,p_task_id uuid,p_message_type text,
 p_payload jsonb,p_correlation_id text default null
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_from nexus.agents%rowtype; v_to nexus.agents%rowtype; v_id uuid; v_corr text;
begin
 if p_from_agent_id is null or p_to_agent_id is null or p_from_agent_id=p_to_agent_id then
  raise exception 'invalid message endpoints'; end if;
 if p_message_type is null or p_message_type not in ('handoff','result','help_request','help_response','status') then
  raise exception 'invalid message type'; end if;
 if jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>16384 then
  raise exception 'invalid message payload'; end if;
 select * into v_from from nexus.agents where id=p_from_agent_id and status='approved';
 select * into v_to from nexus.agents where id=p_to_agent_id and status='approved';
 if v_from.id is null or v_to.id is null then raise exception 'message endpoints must be approved agents'; end if;
 if p_task_id is null or not exists(select 1 from nexus.tasks where id=p_task_id) then
  raise exception 'invalid task reference'; end if;
 v_corr:=coalesce(nullif(left(coalesce(p_correlation_id,''),128),''),gen_random_uuid()::text);
 insert into nexus.agent_messages(correlation_id,from_agent_id,to_agent_id,from_division_code,to_division_code,
  task_id,message_type,payload,status,delivered_at)
 values(v_corr,p_from_agent_id,p_to_agent_id,v_from.division_code,v_to.division_code,
  p_task_id,p_message_type,p_payload,'delivered',now()) returning id into v_id;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('agent',v_from.name,'agent.message_sent','agent_message',v_id::text,'success',v_corr,
  jsonb_build_object('from_division',v_from.division_code,'to_division',v_to.division_code,
   'message_type',p_message_type,'task_id',p_task_id));
 return v_id;
end $function$;
revoke all on function public.nexus_agent_message_send(uuid,uuid,uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.nexus_agent_message_send(uuid,uuid,uuid,text,jsonb,text) to service_role;

create or replace function public.nexus_agent_messages(
 p_owner_subject text,p_task_id uuid default null,p_limit integer default 50
) returns table(id uuid,correlation_id text,from_division_code text,to_division_code text,
 message_type text,payload jsonb,status text,task_id uuid,created_at timestamptz)
language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 return query
 select m.id,m.correlation_id,m.from_division_code,m.to_division_code,m.message_type,m.payload,m.status,m.task_id,m.created_at
 from nexus.agent_messages m
 where p_task_id is null or m.task_id=p_task_id
 order by m.created_at desc
 limit greatest(1,least(coalesce(p_limit,50),100));
end $function$;
revoke all on function public.nexus_agent_messages(text,uuid,integer) from public,anon,authenticated;
grant execute on function public.nexus_agent_messages(text,uuid,integer) to service_role;

create or replace function public.nexus_agent_message_ack(
 p_owner_subject text,p_message_id uuid,p_actor_id text,p_status text,p_note text default null
) returns boolean language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_success boolean;
begin
 if p_status not in ('acknowledged','rejected') or p_actor_id is null
   or char_length(p_actor_id) not between 1 and 96 then raise exception 'invalid acknowledgement'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 update nexus.agent_messages set status=p_status,acknowledged_at=now(),note=left(p_note,512)
 where id=p_message_id and status='delivered';
 v_success:=found;
 if v_success then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'agent',left(p_actor_id,96),'agent.message_'||p_status,'agent_message',p_message_id::text,
   case when p_status='acknowledged' then 'success' else 'failure' end,m.correlation_id,
   jsonb_build_object('note',left(coalesce(p_note,''),256))
  from nexus.agent_messages m where m.id=p_message_id;
 end if;
 return v_success;
end $function$;
revoke all on function public.nexus_agent_message_ack(text,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.nexus_agent_message_ack(text,uuid,text,text,text) to service_role;

create or replace function public.nexus_orchestrator_agent_id()
returns uuid language sql stable security definer set search_path=pg_catalog,nexus as $function$
 select a.id from nexus.agents a where a.division_code='06' and a.status='approved'
 order by a.version desc,a.created_at desc limit 1
$function$;
revoke all on function public.nexus_orchestrator_agent_id() from public,anon,authenticated;
grant execute on function public.nexus_orchestrator_agent_id() to service_role;

-- 4. Orchestrator: deterministic routing matrix (section 35.5) and safe queue dispatch.
create or replace function public.nexus_orchestration_route(p_goal text)
returns table(division_code text,agent_id uuid,agent_name text,task_type text,rationale text,
 confidence text,supporting_divisions text[],owner_approval_required boolean)
language sql stable security definer set search_path=pg_catalog,nexus as $function$
 with input as (select lower(coalesce(p_goal,'')) as g),
 rule as (
  select
   case
    when g ~ '(withdraw|penarikan dana|tarik dana|live trading|order nyata|api key|secret|kunci api|kredensial|deploy produksi|production deploy|pembayaran|bayar|paid|langganan berbayar)' then '06'
    when g ~ '(keamanan|security|autorisasi|otorisasi|autentikasi|authentication|rate limit|abuse|backup|pemulihan|ero fs|data_dir|audit keamanan)' then '01'
    when g ~ '(exchange|binance|bybit|saldo|balance|posisi|position|akun|account|testnet|api key exchange)' then '03'
    when g ~ '(ai council|ai workspace|command center|prompt|model ai|berita|news|intelijen|riset data)' then '02'
    when g ~ '(quant|formula|backtest|sinyal|signal|analisa|analisis|market research)' then '04'
    when g ~ '(tampilan|dashboard|sidebar|halaman|menu|tombol|mobile|desktop|css|frontend|layout|warna|aksesibilitas|ui/ux)' then '02'
    when g ~ '(test|testing|qa|ci|build|deploy|hostless|regresi|smoke|rilis|release|rollback)' then '05'
    when g ~ '(memory|memori|knowledge|pengetahuan|dokumen|charter|shared memory|catatan proyek)' then '07'
    when g ~ '(procurement|pengadaan|vendor|tool|tools|harga|pricing|lisensi|license|alternatif gratis)' then '08'
    else '06'
   end as division_code,
   case
    when g ~ '(withdraw|penarikan dana|tarik dana|live trading|order nyata|api key|secret|kunci api|kredensial|deploy produksi|production deploy|pembayaran|bayar|paid|langganan berbayar)' then true
    else false
   end as owner_approval_required,
   case
    when g ~ '(keamanan|security|autorisasi|otorisasi|autentikasi|authentication|rate limit|abuse|backup|pemulihan|ero fs|data_dir|audit keamanan|exchange|binance|bybit|saldo|balance|posisi|position|akun|account|testnet|ai council|ai workspace|command center|prompt|model ai|berita|news|intelijen|riset data|quant|formula|backtest|sinyal|signal|analisa|analisis|market research|tampilan|dashboard|sidebar|halaman|menu|tombol|mobile|desktop|css|frontend|layout|warna|aksesibilitas|ui/ux|test|testing|qa|ci|build|deploy|hostless|regresi|smoke|rilis|release|rollback|memory|memori|knowledge|pengetahuan|dokumen|charter|shared memory|catatan proyek|procurement|pengadaan|vendor|tool|tools|harga|pricing|lisensi|license|alternatif gratis)' then 'high'
    else 'low'
   end as confidence,
   g
  from input
 ),
 mapped as (
  select r.division_code,r.owner_approval_required,r.confidence,r.g,
   case
    when r.division_code='04' and r.g ~ '(quant|formula|backtest|sinyal|signal)' then 'quant.analyze'
    when r.division_code='08' then 'division.research'
    when r.division_code='06' then 'orchestration.handoff'
    else 'division.audit'
   end as task_type,
   case r.division_code
    when '01' then array['05','06'] when '02' then array['05'] when '03' then array['01','05']
    when '04' then array['07','05'] when '05' then array['06'] when '06' then array['05','07']
    when '07' then array['06','05'] else array['01','05']
   end as supporting_divisions,
   case r.division_code
    when '01' then 'Divisi 01 Security & Reliability: aturan keamanan/autentikasi/secret. Observasi + proposal patch minimal.'
    when '02' then 'Divisi 02 Intelligence & UI/UX: riset/prompt/berita dan perubahan tampilan tanpa merusak menu dan kontrak API lama.'
    when '03' then 'Divisi 03 Exchange & Trading Systems: read-only, no order, no withdrawal, no secret in chat.'
    when '04' then 'Divisi 04 Quant Trading: analisis deterministik publik; proposal sinyal, bukan order.'
    when '05' then 'Divisi 05 QA/Testing/DevOps: bukti tes/CI/LIVE terpisah; review independen.'
    when '06' then 'Divisi 06 Agent Platform: koordinasi NEXUS, queue, worker, dan agen lain.'
    when '07' then 'Divisi 07 Knowledge & Memory: charter/memory terarah, tanpa mencampur divisi lain.'
    else 'Divisi 08 Procurement & Tools: riset tool gratis; rekomendasi, bukan aktivasi berbayar.'
   end as rationale
  from rule r
 )
 select m.division_code,a.id,a.name,m.task_type,m.rationale,m.confidence,m.supporting_divisions,m.owner_approval_required
 from mapped m
 left join lateral (
  select ag.id,ag.name from nexus.agents ag
  where ag.division_code=m.division_code and ag.status='approved'
  order by ag.version desc,ag.created_at desc limit 1
 ) a on true
$function$;
revoke all on function public.nexus_orchestration_route(text) from public,anon,authenticated;
grant execute on function public.nexus_orchestration_route(text) to service_role;

create or replace function public.nexus_orchestrate(
 p_owner_subject text,p_goal text,p_priority smallint default 0,p_correlation_id text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_route record; v_task_id uuid; v_msg_id uuid;
 v_key text; v_bucket bigint; v_corr text; v_orchestrator uuid;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 if p_goal is null or char_length(trim(p_goal))<3 or char_length(p_goal)>4000 then raise exception 'invalid goal'; end if;
 select * into v_route from public.nexus_orchestration_route(p_goal) limit 1;
 if not found then
  return jsonb_build_object('status','NO_APPROVED_AGENT','goal',left(p_goal,500),
   'note','No route could be resolved; nothing was dispatched.');
 end if;
 if v_route.agent_id is null then
  return jsonb_build_object('status','NO_APPROVED_AGENT','goal',left(p_goal,500),
   'note','No approved agent could be resolved; nothing was dispatched.');
 end if;
 if v_route.owner_approval_required then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('service','nexus-orchestrator','orchestration.blocked','agent',v_route.agent_id::text,'denied',
   coalesce(nullif(p_correlation_id,''),gen_random_uuid()::text),
   jsonb_build_object('division_code',v_route.division_code,'reason','owner_approval_required','goal',left(p_goal,500)));
  return jsonb_build_object('status','BLOCKED_OWNER_APPROVAL_REQUIRED',
   'division_code',v_route.division_code,'agent_name',v_route.agent_name,
   'note','NOT DISPATCHED. High-risk action requires explicit BOS approval.');
 end if;
 v_bucket:=floor(extract(epoch from clock_timestamp())/300)::bigint;
 v_key:='orchestrate-'||md5(p_owner_subject||'|'||v_route.division_code||'|'||v_route.task_type||'|'||p_goal||'|'||v_bucket);
 v_task_id:=public.nexus_enqueue_task(v_route.task_type,p_owner_subject,v_key,
  jsonb_build_object('division_code',v_route.division_code,'goal',left(p_goal,2000),
   'rationale',v_route.rationale,'confidence',v_route.confidence,
   'supporting_divisions',v_route.supporting_divisions,'orchestrated_by','nexus')::text,
  (greatest(-100,least(100,coalesce(p_priority,0))))::smallint);
 v_corr:=coalesce(nullif(left(coalesce(p_correlation_id,''),128),''),gen_random_uuid()::text);
 v_orchestrator:=public.nexus_orchestrator_agent_id();
 if v_orchestrator is not null and v_orchestrator<>v_route.agent_id then
  v_msg_id:=public.nexus_agent_message_send(v_orchestrator,v_route.agent_id,v_task_id,'handoff',
   jsonb_build_object('goal',left(p_goal,2000),'rationale',v_route.rationale,
    'acceptance','observe/propose only; tests and evidence required; no merge/deploy/trade'),v_corr);
 end if;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('service','nexus-orchestrator','orchestration.routed','task',v_task_id::text,'success',v_corr,
  jsonb_build_object('division_code',v_route.division_code,'agent_name',v_route.agent_name,
   'task_type',v_route.task_type,'confidence',v_route.confidence,'message_id',v_msg_id));
 return jsonb_build_object('status','ROUTED','task_id',v_task_id,'division_code',v_route.division_code,
  'agent_id',v_route.agent_id,'agent_name',v_route.agent_name,'task_type',v_route.task_type,
  'rationale',v_route.rationale,'confidence',v_route.confidence,
  'supporting_divisions',v_route.supporting_divisions,'message_id',v_msg_id,'correlation_id',v_corr,
  'owner_approval_required',false,'execution_mode','OBSERVE_PROPOSE_ONLY',
  'note','Task queued and handoff recorded; specialist implementation and QA remain human/division work.');
end $function$;
revoke all on function public.nexus_orchestrate(text,text,smallint,text) from public,anon,authenticated;
grant execute on function public.nexus_orchestrate(text,text,smallint,text) to service_role;

create or replace function public.nexus_orchestration_report(
 p_owner_subject text,p_task_id uuid
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_task jsonb; v_messages jsonb; v_agents jsonb;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select jsonb_build_object('id',t.id,'task_type',t.task_type,'status',t.status,'priority',t.priority,
  'autonomy_stage',t.autonomy_stage,'assigned_agent_id',t.assigned_agent_id,
  'input_ref',t.input_ref,'output_ref',t.output_ref,'attempt_count',t.attempt_count,
  'created_at',t.created_at,'updated_at',t.updated_at) into v_task
 from nexus.tasks t where t.id=p_task_id;
 if v_task is null then return jsonb_build_object('status','TASK_NOT_FOUND'); end if;
 select coalesce(jsonb_agg(jsonb_build_object('from_division',m.from_division_code,
  'to_division',m.to_division_code,'type',m.message_type,'payload',m.payload,'status',m.status,
  'created_at',m.created_at) order by m.created_at),'[]'::jsonb) into v_messages
 from nexus.agent_messages m where m.task_id=p_task_id;
 select coalesce(jsonb_agg(jsonb_build_object('division_code',a.division_code,'name',a.name,
  'status',a.status,'version',a.version) order by a.division_code),'[]'::jsonb) into v_agents
 from nexus.agents a where a.status='approved' and a.division_code ~ '^0[1-8]$';
 return jsonb_build_object('status','REPORT','task',v_task,'messages',v_messages,'registered_agents',v_agents,
  'execution_mode','OBSERVE_PROPOSE_ONLY');
end $function$;
revoke all on function public.nexus_orchestration_report(text,uuid) from public,anon,authenticated;
grant execute on function public.nexus_orchestration_report(text,uuid) to service_role;

-- Forward a queued task to another approved division agent (agent communication through the queue).
create or replace function public.nexus_task_forward(
 p_owner_subject text,p_task_id uuid,p_to_agent_id uuid,p_reason text default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_owner_count bigint; v_owner text; v_task nexus.tasks%rowtype; v_to nexus.agents%rowtype;
 v_from uuid; v_msg uuid;
begin
 if p_owner_subject is null or length(p_owner_subject)>128 then raise exception 'invalid owner'; end if;
 select count(distinct owner_subject),min(owner_subject) into v_owner_count,v_owner from nexus.conversations;
 if v_owner_count<>1 or v_owner is distinct from p_owner_subject then raise exception 'forbidden' using errcode='42501'; end if;
 select * into v_task from nexus.tasks where id=p_task_id for update;
 if not found then return jsonb_build_object('status','TASK_NOT_FOUND'); end if;
 if v_task.status<>'queued' then return jsonb_build_object('status','TASK_NOT_QUEUED','task_status',v_task.status); end if;
 select * into v_to from nexus.agents where id=p_to_agent_id and status='approved';
 if v_to.id is null then raise exception 'target agent not approved'; end if;
 if v_to.capability_manifest->>'merge_code'='true' or v_to.capability_manifest->>'deploy'='true'
   or v_to.capability_manifest->>'execute_trade'='true' or v_to.capability_manifest->>'withdraw'='true' then
  raise exception 'target agent is not observe/propose only';
 end if;
 v_from:=coalesce(v_task.assigned_agent_id,public.nexus_orchestrator_agent_id());
 update nexus.tasks set assigned_agent_id=p_to_agent_id,updated_at=now() where id=p_task_id;
 if v_from is not null and v_from<>p_to_agent_id then
  v_msg:=public.nexus_agent_message_send(v_from,p_to_agent_id,p_task_id,'handoff',
   jsonb_build_object('reason',left(coalesce(p_reason,'queue reassignment by NEXUS'),1000),
    'task_type',v_task.task_type,'mode','observe_propose_only'),gen_random_uuid()::text);
 end if;
 insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
 values('owner',left(p_owner_subject,96),'task.forwarded','task',p_task_id::text,'success',gen_random_uuid()::text,
  jsonb_build_object('to_agent_id',p_to_agent_id,'division_code',v_to.division_code,'message_id',v_msg));
 return jsonb_build_object('status','FORWARDED','task_id',p_task_id,'to_agent_id',p_to_agent_id,
  'division_code',v_to.division_code,'message_id',v_msg);
end $function$;
revoke all on function public.nexus_task_forward(text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.nexus_task_forward(text,uuid,uuid,text) to service_role;

-- 5. Extend queue admission and claim gates for the three orchestration task types.
--    The quant.analyze branch is preserved verbatim; no trading permission is added.
create or replace function public.nexus_enqueue_task(
 p_task_type text,p_requested_by text,p_idempotency_key text,p_input_ref text default null,p_priority smallint default 0
) returns uuid language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_id uuid; v_agent_id uuid; v_division text; v_orchestrated boolean := false;
begin
 if p_task_type not in ('knowledge.ingest','system.healthcheck','quant.analyze',
   'division.audit','division.research','orchestration.handoff') then raise exception 'task type not allowlisted'; end if;
 if p_requested_by is null or length(trim(p_requested_by)) not between 1 and 128
  or p_idempotency_key is null or length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'requester and bounded idempotency key required';
 end if;
 if p_task_type='quant.analyze' then
  select id into v_agent_id from nexus.agents where division_code='04' and name='Quant Trading Agent'
   and version='1.0.0' and status='approved' and capability_manifest->>'read_public_market'='true'
   and capability_manifest->>'run_quant_engine'='true' and capability_manifest->>'execute_trade'='false'
   and capability_manifest->>'withdraw'='false' limit 1;
  if v_agent_id is null then raise exception 'quant agent not approved'; end if;
  if p_input_ref is null or octet_length(p_input_ref)>2048 then raise exception 'quant input required or too large'; end if;
 elsif p_task_type in ('division.audit','division.research','orchestration.handoff') then
  v_orchestrated:=true;
  if p_input_ref is null or jsonb_typeof(p_input_ref::jsonb) is distinct from 'object'
   or octet_length(p_input_ref)>4096 then raise exception 'orchestration input required or too large'; end if;
  v_division:=p_input_ref::jsonb->>'division_code';
  if v_division is null or v_division !~ '^0[1-8]$' then raise exception 'invalid division code'; end if;
  select id into v_agent_id from nexus.agents a where a.division_code=v_division and a.status='approved'
   and a.capability_manifest->>'merge_code' is distinct from 'true'
   and a.capability_manifest->>'deploy' is distinct from 'true'
   and a.capability_manifest->>'change_permissions' is distinct from 'true'
   and a.capability_manifest->>'read_secrets' is distinct from 'true'
   and a.capability_manifest->>'execute_trade' is distinct from 'true'
   and a.capability_manifest->>'withdraw' is distinct from 'true'
  order by a.version desc,a.created_at desc limit 1;
  if v_agent_id is null then raise exception 'division agent not approved or unsafe'; end if;
 end if;
 insert into nexus.tasks as existing(task_type,requested_by,assigned_agent_id,autonomy_stage,idempotency_key,
  input_ref,priority,max_attempts,deadline_at)
 values(p_task_type,p_requested_by,v_agent_id,
  case when p_task_type='quant.analyze' or v_orchestrated then 'propose' else 'observe' end,
  p_idempotency_key,p_input_ref,greatest(-100,least(100,coalesce(p_priority,0))),
  case when p_task_type='quant.analyze' then 3 else 1 end,
  case when p_task_type='quant.analyze' then now()+interval '15 minutes'
       when v_orchestrated then now()+interval '30 minutes' else null end)
 on conflict(requested_by,idempotency_key) do update set updated_at=now()
  where existing.task_type=excluded.task_type and existing.input_ref is not distinct from excluded.input_ref
 returning id into v_id;
 if v_id is null then raise exception 'idempotency key conflicts with another task'; end if;
 return v_id;
end $function$;
revoke all on function public.nexus_enqueue_task(text,text,text,text,smallint) from public,anon,authenticated;
grant execute on function public.nexus_enqueue_task(text,text,text,text,smallint) to service_role;

create or replace function public.nexus_claim_task(p_worker text,p_lease_seconds integer default 90)
returns setof nexus.tasks language plpgsql security definer set search_path=pg_catalog,nexus as $function$
declare v_controls nexus.runtime_controls%rowtype; v_expired nexus.tasks%rowtype; v_claimed nexus.tasks%rowtype; v_active integer;
begin
 if p_worker is null or length(trim(p_worker)) not between 1 and 128 then raise exception 'invalid worker id'; end if;
 select * into v_controls from nexus.runtime_controls where id=true for update;
 if not found or not v_controls.worker_enabled or v_controls.paused or v_controls.kill_switch
  or v_controls.daily_budget_usd is distinct from 0::numeric or v_controls.max_concurrency<>1
  or v_controls.autonomy_stage not in (0,1) then return; end if;
 for v_expired in
  update nexus.tasks set status=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then 'queued' else 'dead_letter' end,
   available_at=case when attempt_count<max_attempts and (deadline_at is null or deadline_at>clock_timestamp())
    then clock_timestamp()+make_interval(secs=>least(900,15*power(2,least(greatest(attempt_count-1,0),6))::integer)+floor(random()*6)::integer)
    else available_at end,
   output_ref=case when attempt_count<max_attempts then 'lease_expired_retry' else 'lease_expired_attempts_exhausted' end,
   lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status in ('claimed','running') and lease_expires_at<=clock_timestamp() returning *
 loop
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(coalesce(v_expired.lease_owner,'unknown'),128),'task.lease_expired','task',v_expired.id::text,
   case when v_expired.status='dead_letter' then 'failure' else 'success' end,gen_random_uuid()::text,
   jsonb_build_object('attempt_count',v_expired.attempt_count,'max_attempts',v_expired.max_attempts,
    'next_status',v_expired.status,'fencing_token',v_expired.fencing_token));
 end loop;
 update nexus.tasks set status='dead_letter',output_ref='task_deadline_expired',lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
  where status='queued' and deadline_at is not null and deadline_at<=clock_timestamp();
 get diagnostics v_active=row_count;
 if v_active>0 then
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  values('worker',left(p_worker,128),'task.deadline_expired','task',null,'failure',gen_random_uuid()::text,jsonb_build_object('count',v_active));
 end if;
 select count(*) into v_active from nexus.tasks where status in ('claimed','running') and lease_expires_at>clock_timestamp();
 if v_active>=v_controls.max_concurrency then return; end if;
 with picked as (
  select t.id from nexus.tasks t where t.status='queued' and t.available_at<=clock_timestamp()
   and t.attempt_count<t.max_attempts and (t.deadline_at is null or t.deadline_at>clock_timestamp())
   and (
    (v_controls.autonomy_stage=0 and t.task_type='system.healthcheck' and t.autonomy_stage='observe')
    or (v_controls.autonomy_stage=1 and (
     (t.task_type in ('system.healthcheck','knowledge.ingest') and t.autonomy_stage in ('observe','propose'))
     or (t.task_type='quant.analyze' and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved' and a.division_code='04'
       and a.capability_manifest->>'read_public_market'='true' and a.capability_manifest->>'run_quant_engine'='true'
       and a.capability_manifest->>'execute_trade'='false' and a.capability_manifest->>'withdraw'='false'
     ))
     or (t.task_type in ('division.audit','division.research','orchestration.handoff') and t.autonomy_stage='propose' and exists(
      select 1 from nexus.agents a where a.id=t.assigned_agent_id and a.status='approved'
       and a.division_code ~ '^0[1-8]$'
       and a.capability_manifest->>'merge_code' is distinct from 'true'
       and a.capability_manifest->>'deploy' is distinct from 'true'
       and a.capability_manifest->>'change_permissions' is distinct from 'true'
       and a.capability_manifest->>'read_secrets' is distinct from 'true'
       and a.capability_manifest->>'execute_trade' is distinct from 'true'
       and a.capability_manifest->>'withdraw' is distinct from 'true'
     ))
    ))
   )
  order by t.priority desc,t.available_at,t.created_at for update skip locked limit 1
 ), claimed as (
  update nexus.tasks t set status='claimed',lease_owner=left(p_worker,128),
   lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(30,least(coalesce(p_lease_seconds,90),300))),
   fencing_token=t.fencing_token+1,attempt_count=t.attempt_count+1,updated_at=clock_timestamp()
  from picked where t.id=picked.id returning t.*
 ), audited as (
  insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
  select 'worker',left(p_worker,128),'task.claim','task',c.id::text,'success',gen_random_uuid()::text,
   jsonb_build_object('task_type',c.task_type,'attempt_count',c.attempt_count,'fencing_token',c.fencing_token,
    'lease_expires_at',c.lease_expires_at,'agent_id',c.assigned_agent_id) from claimed c returning entity_id
 )
 select c.* into v_claimed from claimed c;
 if found then return next v_claimed; end if;
 return;
end $function$;
revoke all on function public.nexus_claim_task(text,integer) from public,anon,authenticated;
grant execute on function public.nexus_claim_task(text,integer) to service_role;

insert into nexus.audit_events(actor_type,actor_id,action,entity_type,entity_id,outcome,correlation_id,metadata)
values('owner','BOS','nexus.multi_division_enabled','platform','2026-12-06','success',gen_random_uuid()::text,
 '{"divisions":8,"registry":"nexus.agents","orchestrator":"division-06","memory":"division+shared","communication":"nexus.agent_messages","mode":"observe_propose_only","live_trading":false,"withdrawal":false}'::jsonb);

commit;
