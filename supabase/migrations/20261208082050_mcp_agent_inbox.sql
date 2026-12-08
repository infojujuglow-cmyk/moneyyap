-- External agents can propose ledger entries. Only a guarded posting function
-- moves a proposal into transactions; pending rows have no financial effect.
create table public.agent_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  oauth_client_id text not null check (length(oauth_client_id) between 1 and 250),
  client_name text not null check (length(client_name) between 1 and 120),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  allowed_space_ids uuid[] not null default '{}',
  allowed_account_ids uuid[] not null default '{}',
  scopes text[] not null default array['context:read','transactions:write'],
  mode text not null default 'review_all' check (mode in ('review_all','auto_eligible','read_only')),
  status text not null default 'active' check (status in ('active','paused','revoked')),
  created_at timestamptz not null default now(),
  last_activity_at timestamptz,
  unique (user_id, oauth_client_id, workspace_id),
  check (scopes <@ array['context:read','transactions:write']::text[])
);

create table public.agent_imports (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid references public.agent_connections(id) on delete set null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  space_id uuid not null references public.spaces(id) on delete restrict,
  request_key text not null check (length(request_key) between 1 and 250),
  source_provider text not null check (length(source_provider) between 1 and 80),
  source_message_id text check (length(source_message_id) <= 250),
  reference_number text check (length(reference_number) <= 120),
  merchant text check (length(merchant) <= 160),
  transaction_date timestamptz not null,
  amount numeric(16,2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  settlement_status text not null default 'unknown' check (settlement_status in ('settled','pending','failed','unknown')),
  type text not null check (type in ('expense','income','transfer','credit_card_payment','refund')),
  source_kind text not null default 'standard' check (source_kind in ('standard','card_purchase','cash_withdrawal','bank_charge')),
  account_from_id uuid references public.accounts(id) on delete restrict,
  account_to_id uuid references public.accounts(id) on delete restrict,
  category_id uuid references public.categories(id) on delete set null,
  confidence numeric(4,3) check (confidence between 0 and 1),
  review_reason text check (length(review_reason) <= 500),
  notes text check (length(notes) <= 2000),
  status text not null default 'pending' check (status in ('pending','recorded','duplicate','rejected','failed')),
  matched_transaction_id uuid references public.transactions(id) on delete set null,
  transaction_id uuid unique references public.transactions(id) on delete set null,
  imported_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles(id) on delete set null,
  unique (user_id, request_key)
);
create index agent_imports_user_status_idx on public.agent_imports(user_id,status,imported_at desc);
create index agent_imports_reference_idx on public.agent_imports(workspace_id,reference_number) where reference_number is not null;
create unique index agent_imports_source_unique on public.agent_imports(user_id,source_provider,source_message_id) where source_message_id is not null;

create table public.agent_import_events (
  id bigint generated always as identity primary key,
  import_id uuid references public.agent_imports(id) on delete set null,
  connection_id uuid references public.agent_connections(id) on delete set null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index agent_import_events_user_idx on public.agent_import_events(user_id,created_at desc);

create or replace function private.validate_agent_connection()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id <> auth.uid() or not public.is_workspace_member(new.workspace_id) then
    raise exception 'Connection owner or workspace is not accessible';
  end if;
  if tg_op = 'UPDATE' and (new.user_id,new.oauth_client_id,new.workspace_id) is distinct from (old.user_id,old.oauth_client_id,old.workspace_id) then
    raise exception 'Connection identity cannot be changed';
  end if;
  if exists (select 1 from unnest(new.allowed_space_ids) sid where not exists
    (select 1 from public.spaces s join public.space_members sm on sm.space_id=s.id
     where s.id=sid and s.workspace_id=new.workspace_id and sm.user_id=new.user_id and not s.is_archived)) then
    raise exception 'Space is not accessible';
  end if;
  if exists (select 1 from unnest(new.allowed_account_ids) aid where not private.can_access_account(aid,new.workspace_id)) then
    raise exception 'Account is not accessible';
  end if;
  if cardinality(new.allowed_space_ids)=0 or cardinality(new.allowed_account_ids)=0 then
    raise exception 'Select at least one Space and account';
  end if;
  return new;
end;
$$;
create trigger agent_connections_validate before insert or update on public.agent_connections
for each row execute function private.validate_agent_connection();

alter table public.agent_connections enable row level security;
alter table public.agent_imports enable row level security;
alter table public.agent_import_events enable row level security;
create policy "owners read connections" on public.agent_connections for select to authenticated using (user_id=auth.uid());
create policy "owners create connections" on public.agent_connections for insert to authenticated with check (user_id=auth.uid() and public.is_workspace_member(workspace_id) and (auth.jwt()->>'client_id') is null);
create policy "owners manage connections" on public.agent_connections for update to authenticated using (user_id=auth.uid() and (auth.jwt()->>'client_id') is null) with check (user_id=auth.uid());
create policy "owners read imports" on public.agent_imports for select to authenticated using
  (user_id=auth.uid() and public.is_workspace_member(workspace_id)
   and (account_from_id is null or private.can_access_account(account_from_id,workspace_id))
   and (account_to_id is null or private.can_access_account(account_to_id,workspace_id)));
create policy "owners read import audit" on public.agent_import_events for select to authenticated using (user_id=auth.uid());
revoke all on public.agent_imports,public.agent_import_events from anon,authenticated;
grant select on public.agent_imports,public.agent_import_events to authenticated;
revoke all on public.agent_connections from anon,authenticated;
grant select,insert on public.agent_connections to authenticated;
grant update(status,mode,allowed_space_ids,allowed_account_ids,scopes,client_name) on public.agent_connections to authenticated;

create or replace function private.post_agent_import(p_id uuid,p_actor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare i public.agent_imports%rowtype; new_id uuid; effect text;
begin
  select * into i from public.agent_imports where id=p_id for update;
  if i.id is null or i.user_id<>p_actor or i.status not in ('pending','duplicate') then raise exception 'Import is unavailable for posting'; end if;
  if i.settlement_status<>'settled' then raise exception 'Only settled payments may be recorded'; end if;
  if not public.is_workspace_member(i.workspace_id)
     or (i.account_from_id is not null and not private.can_access_account(i.account_from_id,i.workspace_id))
     or (i.account_to_id is not null and not private.can_access_account(i.account_to_id,i.workspace_id)) then
    raise exception 'Account or workspace permission has changed';
  end if;
  if exists (select 1 from public.accounts a where a.id in (i.account_from_id,i.account_to_id) and a.currency<>i.currency) then
    raise exception 'Currency conversion is not configured for this account; review the amount in account currency';
  end if;
  if (i.source_kind='card_purchase' and (i.type<>'expense' or not exists(select 1 from public.accounts where id=i.account_from_id and type='credit_card')))
     or (i.source_kind='cash_withdrawal' and (i.type<>'transfer' or not exists(select 1 from public.accounts where id=i.account_to_id and type='cash')))
     or (i.source_kind='bank_charge' and (i.type<>'expense' or not exists(select 1 from public.accounts where id=i.account_from_id and type='bank'))) then
    raise exception 'Source kind does not match account and financial effect';
  end if;
  effect := case when i.type='expense' then 'expense' when i.type in ('income','refund') then 'income' else 'internal_transfer' end;
  insert into public.transactions(workspace_id,space_id,created_by,type,financial_effect,ownership_status,
    amount,currency,merchant,counterparty_name,category_id,account_from_id,account_to_id,
    transaction_date,notes,reference_number,ai_parsed,ai_confidence,classification_review_required,raw_extraction)
  values(i.workspace_id,i.space_id,p_actor,i.type,effect,
    case when effect='internal_transfer' then 'owned' else 'external' end,
    i.amount,i.currency,i.merchant,i.merchant,i.category_id,i.account_from_id,i.account_to_id,
    i.transaction_date,i.notes,i.reference_number,true,i.confidence,false,
    jsonb_build_object('source','agent_import','import_id',i.id,'provider',i.source_provider,'kind',i.source_kind))
  returning id into new_id;
  update public.agent_imports set status='recorded',transaction_id=new_id,decided_at=now(),decided_by=p_actor where id=i.id;
  insert into public.agent_import_events(import_id,connection_id,user_id,action,details)
  values(i.id,i.connection_id,p_actor,'recorded',jsonb_build_object('transaction_id',new_id));
  return new_id;
end;
$$;

create or replace function public.agent_submit_import(p_connection_id uuid,p_payload jsonb)
returns public.agent_imports language plpgsql security definer set search_path = '' as $$
declare c public.agent_connections%rowtype; i public.agent_imports%rowtype;
  actor uuid:=auth.uid(); client text:=auth.jwt()->>'client_id';
  wid uuid; sid uuid; from_id uuid; to_id uuid; cat_id uuid; typ text; amt numeric; dt timestamptz;
  ref text; msg text; provider text; request_id text; matched uuid; acct uuid;
begin
  if actor is null or jsonb_typeof(p_payload)<>'object' then raise exception 'Authentication and an import object are required'; end if;
  perform pg_advisory_xact_lock(hashtext(actor::text));
  if (select count(*) from public.agent_imports where user_id=actor and imported_at>now()-interval '1 minute')>=60 then
    raise exception 'Import rate limit exceeded';
  end if;
  if p_connection_id is null then
    if client is not null then raise exception 'Agent connection required'; end if;
  else
    select * into c from public.agent_connections where id=p_connection_id and user_id=actor and oauth_client_id=client and status='active';
    if c.id is null or c.mode='read_only' or not ('transactions:write'=any(c.scopes)) then raise exception 'Agent is not authorized to write'; end if;
  end if;
  wid := (p_payload->>'workspace_id')::uuid; sid := (p_payload->>'space_id')::uuid;
  from_id := nullif(p_payload->>'account_from_id','')::uuid; to_id := nullif(p_payload->>'account_to_id','')::uuid;
  cat_id := nullif(p_payload->>'category_id','')::uuid;
  typ := p_payload->>'type'; amt := (p_payload->>'amount')::numeric; dt := (p_payload->>'transaction_date')::timestamptz;
  ref := nullif(trim(p_payload->>'reference_number'),''); msg := nullif(trim(p_payload->>'source_message_id'),'');
  provider := nullif(trim(p_payload->>'source_provider'),''); request_id := nullif(trim(p_payload->>'request_key'),'');
  if request_id is null or provider is null or dt is null or amt is null or amt<=0 or amt>99999999999999.99
     or typ is null or typ not in ('expense','income','transfer','credit_card_payment','refund')
     or coalesce(p_payload->>'currency','') !~ '^[A-Z]{3}$'
     or coalesce(p_payload->>'settlement_status','unknown') not in ('settled','pending','failed','unknown')
     or length(request_id)>250 or length(provider)>80 or length(coalesce(ref,''))>120 or length(coalesce(msg,''))>250
     or length(coalesce(p_payload->>'merchant',''))>160 or length(coalesce(p_payload->>'notes',''))>2000 then
    raise exception 'Invalid import fields';
  end if;
  if not public.is_workspace_member(wid) or not exists
     (select 1 from public.spaces s join public.space_members sm on sm.space_id=s.id
      where s.id=sid and s.workspace_id=wid and sm.user_id=actor and not s.is_archived) then
    raise exception 'Workspace or Space is not accessible';
  end if;
  if c.id is not null and (c.workspace_id<>wid or not sid=any(c.allowed_space_ids)) then raise exception 'Space is outside agent scope'; end if;
  foreach acct in array array[from_id,to_id] loop
    if acct is not null and (not private.can_access_account(acct,wid)
       or (c.id is not null and not acct=any(c.allowed_account_ids))) then raise exception 'Account is outside agent scope'; end if;
  end loop;
  if (typ='expense' and (from_id is null or to_id is not null))
     or (typ in ('income','refund') and (from_id is not null or to_id is null))
     or (typ in ('transfer','credit_card_payment') and (from_id is null or to_id is null or from_id=to_id or cat_id is not null)) then
    raise exception 'Account direction or category is inconsistent with transaction type';
  end if;
  if typ='credit_card_payment' and not exists(select 1 from public.accounts where id=to_id and type='credit_card') then
    raise exception 'Card payment must target a credit card';
  end if;
  if coalesce(p_payload->>'source_kind','standard') not in ('standard','card_purchase','cash_withdrawal','bank_charge') then
    raise exception 'Unknown source kind';
  end if;
  if (p_payload->>'source_kind'='card_purchase' and (typ<>'expense' or not exists(select 1 from public.accounts where id=from_id and type='credit_card')))
     or (p_payload->>'source_kind'='cash_withdrawal' and (typ<>'transfer' or not exists(select 1 from public.accounts where id=to_id and type='cash')))
     or (p_payload->>'source_kind'='bank_charge' and (typ<>'expense' or not exists(select 1 from public.accounts where id=from_id and type='bank'))) then
    raise exception 'Source kind does not match financial effect and account type';
  end if;
  if cat_id is not null and not exists(select 1 from public.categories where id=cat_id and workspace_id=wid and space_id=sid
      and type=case when typ='income' then 'income' else 'expense' end and not is_archived) then
    raise exception 'Category does not match Space and financial effect';
  end if;
  perform pg_advisory_xact_lock(hashtext(wid::text || ':' || coalesce(ref,lower(coalesce(p_payload->>'merchant','')) || ':' || dt::date::text || ':' || amt::text)));
  select * into i from public.agent_imports where user_id=actor and request_key=request_id;
  if i.id is not null then return i; end if;
  if msg is not null then
    select * into i from public.agent_imports where user_id=actor and source_provider=provider and source_message_id=msg;
    if i.id is not null then return i; end if;
  end if;
  -- Exact bank references, then same-day amount/account/merchant overlap. Ambiguous
  -- matches remain visible as duplicates; no proposed item is silently dropped.
  select t.id into matched from public.transactions t
   where t.workspace_id=wid and t.amount=amt and t.currency=p_payload->>'currency'
     and ((from_id is not null and t.account_from_id=from_id)
       or (to_id is not null and t.account_to_id=to_id))
     and ((ref is not null and t.reference_number=ref)
       or (t.transaction_date between dt-interval '1 day' and dt+interval '1 day'
           and lower(coalesce(t.merchant,''))=lower(coalesce(p_payload->>'merchant',''))))
   limit 1;
  if matched is null and ref is not null then
    select x.transaction_id into matched from public.agent_imports x
     where x.workspace_id=wid and x.reference_number=ref and x.amount=amt and x.currency=p_payload->>'currency'
       and x.status='recorded' and x.transaction_id is not null limit 1;
  end if;
  if matched is null and exists
    (select 1 from public.agent_imports x where x.workspace_id=wid
       and x.amount=amt and x.currency=p_payload->>'currency' and x.status in ('pending','duplicate','recorded')
       and ((ref is not null and x.reference_number=ref)
         or (ref is null and x.transaction_date between dt-interval '1 day' and dt+interval '1 day'
           and lower(coalesce(x.merchant,''))=lower(coalesce(p_payload->>'merchant',''))))
       and ((from_id is not null and x.account_from_id=from_id) or (to_id is not null and x.account_to_id=to_id))) then
    matched := '00000000-0000-0000-0000-000000000000'::uuid;
  end if;
  insert into public.agent_imports(connection_id,user_id,workspace_id,space_id,request_key,source_provider,
    source_message_id,reference_number,merchant,transaction_date,amount,currency,type,account_from_id,
    account_to_id,category_id,confidence,review_reason,notes,status,matched_transaction_id,settlement_status,source_kind)
  values(p_connection_id,actor,wid,sid,request_id,provider,msg,ref,nullif(p_payload->>'merchant',''),dt,amt,
    p_payload->>'currency',typ,from_id,to_id,cat_id,nullif(p_payload->>'confidence','')::numeric,
    left(coalesce(p_payload->>'review_reason',case when matched is not null then 'Possible duplicate' end),500),p_payload->>'notes',case when matched is null then 'pending' else 'duplicate' end,
    case when matched='00000000-0000-0000-0000-000000000000'::uuid then null else matched end,
    coalesce(p_payload->>'settlement_status','unknown'),coalesce(p_payload->>'source_kind','standard'))
  returning * into i;
  insert into public.agent_import_events(import_id,connection_id,user_id,action)
  values(i.id,p_connection_id,actor,'submitted');
  if c.id is not null then update public.agent_connections set last_activity_at=now() where id=c.id; end if;
  if c.mode='auto_eligible' and i.status='pending' and typ in ('expense','income')
     and ref is not null and msg is not null and cat_id is not null
     and coalesce((p_payload->>'force_review')::boolean,false)=false
     and coalesce(p_payload->>'settlement_status','')='settled'
     and coalesce((p_payload->>'confidence')::numeric,0)>=0.95 then
    perform private.post_agent_import(i.id,actor);
    select * into i from public.agent_imports where id=i.id;
  end if;
  return i;
end;
$$;

create or replace function public.agent_approve_import(p_id uuid,p_changes jsonb default '{}'::jsonb)
returns public.agent_imports language plpgsql security definer set search_path = '' as $$
declare i public.agent_imports%rowtype;
begin
  if auth.uid() is null or (auth.jwt()->>'client_id') is not null then raise exception 'User approval required'; end if;
  select * into i from public.agent_imports where id=p_id and user_id=auth.uid() for update;
  if i.id is null or i.status not in ('pending','duplicate') then raise exception 'Only pending or duplicate imports can be approved'; end if;
  if p_changes <> '{}'::jsonb then
    if jsonb_typeof(p_changes)<>'object' or octet_length(p_changes::text)>4096
       or exists(select 1 from jsonb_object_keys(p_changes) k where k not in
          ('space_id','type','amount','currency','transaction_date','merchant','category_id',
           'account_from_id','account_to_id','notes','settlement_status','source_kind')) then
      raise exception 'Unsupported change';
    end if;
    update public.agent_imports set
      space_id=coalesce((p_changes->>'space_id')::uuid,space_id),
      type=coalesce(p_changes->>'type',type), amount=coalesce((p_changes->>'amount')::numeric,amount),
      currency=coalesce(p_changes->>'currency',currency), transaction_date=coalesce((p_changes->>'transaction_date')::timestamptz,transaction_date),
      merchant=case when p_changes ? 'merchant' then p_changes->>'merchant' else merchant end,
      category_id=case when p_changes ? 'category_id' then (p_changes->>'category_id')::uuid else category_id end,
      account_from_id=case when p_changes ? 'account_from_id' then (p_changes->>'account_from_id')::uuid else account_from_id end,
      account_to_id=case when p_changes ? 'account_to_id' then (p_changes->>'account_to_id')::uuid else account_to_id end,
      notes=case when p_changes ? 'notes' then p_changes->>'notes' else notes end,
      settlement_status=coalesce(p_changes->>'settlement_status',settlement_status),
      source_kind=coalesce(p_changes->>'source_kind',source_kind)
    where id=p_id;
    insert into public.agent_import_events(import_id,connection_id,user_id,action,details)
    values(p_id,i.connection_id,auth.uid(),'edited',p_changes);
  end if;
  perform private.post_agent_import(p_id,auth.uid());
  select * into i from public.agent_imports where id=p_id;
  return i;
end;
$$;

create or replace function public.agent_reject_import(p_id uuid)
returns public.agent_imports language plpgsql security definer set search_path = '' as $$
declare i public.agent_imports%rowtype;
begin
  if auth.uid() is null or (auth.jwt()->>'client_id') is not null then raise exception 'User action required'; end if;
  update public.agent_imports set status='rejected',decided_at=now(),decided_by=auth.uid()
    where id=p_id and user_id=auth.uid() and status in ('pending','duplicate') returning * into i;
  if i.id is null then raise exception 'Only pending or duplicate imports can be rejected'; end if;
  insert into public.agent_import_events(import_id,connection_id,user_id,action) values(i.id,i.connection_id,auth.uid(),'rejected');
  return i;
end;
$$;
create or replace function public.agent_fail_import(p_id uuid,p_reason text)
returns public.agent_imports language plpgsql security definer set search_path='' as $$
declare i public.agent_imports%rowtype;
begin
  if auth.uid() is null or (auth.jwt()->>'client_id') is not null then raise exception 'User action required'; end if;
  update public.agent_imports set status='failed',review_reason=left(coalesce(nullif(trim(p_reason),''),'Marked failed by user'),500),
    decided_at=now(),decided_by=auth.uid()
    where id=p_id and user_id=auth.uid() and status in ('pending','duplicate') returning * into i;
  if i.id is null then raise exception 'Only open imports can be marked failed'; end if;
  insert into public.agent_import_events(import_id,connection_id,user_id,action) values(i.id,i.connection_id,auth.uid(),'failed');
  return i;
end;
$$;
create or replace function public.agent_touch_connection(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or (auth.jwt()->>'client_id') is null then raise exception 'OAuth client required'; end if;
  update public.agent_connections set last_activity_at=now()
    where id=p_id and user_id=auth.uid() and oauth_client_id=auth.jwt()->>'client_id'
      and status='active' and (last_activity_at is null or last_activity_at<now()-interval '1 minute');
end;
$$;
revoke all on function public.agent_submit_import(uuid,jsonb),public.agent_approve_import(uuid,jsonb),public.agent_reject_import(uuid),public.agent_fail_import(uuid,text) from public,anon;
grant execute on function public.agent_submit_import(uuid,jsonb),public.agent_approve_import(uuid,jsonb),public.agent_reject_import(uuid),public.agent_fail_import(uuid,text) to authenticated;
revoke all on function private.post_agent_import(uuid,uuid),private.validate_agent_connection() from public,anon,authenticated;

-- OAuth access tokens are also Supabase API tokens. A dedicated JWT role is
-- essential: the app's existing authenticated policies are intentionally broad.
-- Enable this hook in Auth settings before enabling the OAuth server.
do $$ begin
  if not exists(select 1 from pg_roles where rolname='moneyyap_mcp') then
    create role moneyyap_mcp nologin;
  end if;
end $$;
grant moneyyap_mcp to authenticator;
grant usage on schema public to moneyyap_mcp;

create or replace function private.moneyyap_mcp_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if nullif(event->'claims'->>'client_id','') is not null then
    event := jsonb_set(event,'{claims,role}','"moneyyap_mcp"'::jsonb);
  end if;
  return event;
end;
$$;
revoke all on function private.moneyyap_mcp_access_token_hook(jsonb) from public,anon,authenticated;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.moneyyap_mcp_access_token_hook(jsonb) to supabase_auth_admin;

create or replace function private.agent_scope_allowed(wid uuid,sid uuid,aid uuid,required_scope text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.agent_connections c
    where c.user_id=auth.uid() and c.oauth_client_id=auth.jwt()->>'client_id'
      and c.workspace_id=wid and c.status='active'
      and required_scope=any(c.scopes)
      and (sid is null or sid=any(c.allowed_space_ids))
      and (aid is null or (aid=any(c.allowed_account_ids) and private.can_access_account(aid,wid)))
      and public.is_workspace_member(wid)
  );
$$;
create or replace function private.agent_request_user_id()
returns uuid language sql stable set search_path='' as $$
  select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid;
$$;
create or replace function private.agent_request_client_id()
returns text language sql stable set search_path='' as $$
  select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'client_id';
$$;
revoke all on function private.agent_scope_allowed(uuid,uuid,uuid,text) from public,anon,authenticated;
grant usage on schema private to moneyyap_mcp;
revoke all on function private.agent_request_user_id(),private.agent_request_client_id() from public,anon,authenticated;
grant execute on function private.agent_scope_allowed(uuid,uuid,uuid,text),private.agent_request_user_id(),private.agent_request_client_id(),private.can_access_account(uuid,uuid) to moneyyap_mcp;

grant select on public.workspaces,public.spaces,public.categories,public.agent_connections,public.agent_imports to moneyyap_mcp;
grant select (id,workspace_id,space_id,name,type,institution,currency,account_last4,is_active,opening_balance)
  on public.accounts to moneyyap_mcp;
grant select (id,workspace_id,space_id,type,amount,currency,merchant,reference_number,transaction_date,
  account_from_id,account_to_id,category_id) on public.transactions to moneyyap_mcp;
create view public.agent_account_balances with (security_invoker=true) as
  select a.id,a.workspace_id,a.space_id,a.name,a.type,a.institution,a.currency,a.account_last4,a.is_active,
    a.opening_balance + private.account_activity_total(a.id,a.workspace_id) as current_balance
  from public.accounts a;
grant select on public.agent_account_balances to moneyyap_mcp;
grant execute on function private.account_activity_total(uuid,uuid) to moneyyap_mcp;

create policy "agents read authorized workspaces" on public.workspaces for select to moneyyap_mcp
  using (private.agent_scope_allowed(id,null,null,'context:read'));
create policy "agents read authorized spaces" on public.spaces for select to moneyyap_mcp
  using (private.agent_scope_allowed(workspace_id,id,null,'context:read'));
create policy "agents read authorized accounts" on public.accounts for select to moneyyap_mcp
  using (private.agent_scope_allowed(workspace_id,null,id,'context:read'));
create policy "agents read authorized categories" on public.categories for select to moneyyap_mcp
  using (space_id is not null and private.agent_scope_allowed(workspace_id,space_id,null,'context:read'));
create policy "agents read authorized transactions" on public.transactions for select to moneyyap_mcp
  using (private.agent_scope_allowed(workspace_id,space_id,account_from_id,'context:read')
    and private.agent_scope_allowed(workspace_id,space_id,account_to_id,'context:read'));
create policy "agents read own connection" on public.agent_connections for select to moneyyap_mcp
  using (user_id=private.agent_request_user_id() and oauth_client_id=private.agent_request_client_id() and status='active');
create policy "agents read scoped import status" on public.agent_imports for select to moneyyap_mcp
  using (user_id=private.agent_request_user_id() and connection_id in
    (select id from public.agent_connections where oauth_client_id=private.agent_request_client_id() and status='active')
    and private.agent_scope_allowed(workspace_id,space_id,account_from_id,'context:read')
    and private.agent_scope_allowed(workspace_id,space_id,account_to_id,'context:read'));

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. Remove that
-- inheritance so the restricted role cannot invoke legacy SECURITY DEFINER RPCs.
revoke execute on all functions in schema public from public,anon,moneyyap_mcp;
grant execute on all functions in schema public to authenticated;
grant execute on all functions in schema public to service_role;
grant execute on function public.agent_submit_import(uuid,jsonb) to moneyyap_mcp;
grant execute on function public.agent_touch_connection(uuid) to moneyyap_mcp;
alter default privileges in schema public revoke execute on functions from public;
