-- Data em que cada PR, commit e task entrou no deploy: a mesma versão pode receber atualizações em dias diferentes.
-- Sem data informada: deploy novo usa a data do deploy; deploy já registrado usa hoje para o que entra agora e mantém a data do que já estava.
-- A data pode ser anterior à do deploy: um deploy criado a partir de outro mantém a data em que cada item já tinha subido.

-- ============================================================
-- 1. Colunas; o que já existe entra na data do deploy
-- ============================================================
alter table public.deployment_pull_requests add column if not exists added_on date;
alter table public.deployment_commits add column if not exists added_on date;
alter table public.deployment_tasks add column if not exists added_on date;

update public.deployment_pull_requests l set added_on = d.deployed_on
from public.deployments d where d.id = l.deployment_id and l.added_on is null;
update public.deployment_commits l set added_on = d.deployed_on
from public.deployments d where d.id = l.deployment_id and l.added_on is null;
update public.deployment_tasks l set added_on = d.deployed_on
from public.deployments d where d.id = l.deployment_id and l.added_on is null;

-- O default é só rede de segurança: as RPCs sempre informam a data.
alter table public.deployment_pull_requests
  alter column added_on set default ((now() at time zone 'America/Sao_Paulo')::date),
  alter column added_on set not null;
alter table public.deployment_commits
  alter column added_on set default ((now() at time zone 'America/Sao_Paulo')::date),
  alter column added_on set not null;
alter table public.deployment_tasks
  alter column added_on set default ((now() at time zone 'America/Sao_Paulo')::date),
  alter column added_on set not null;

-- ============================================================
-- 2. Regra da data de entrada de um item
-- ============================================================
-- Primeira versão desta migration tinha um parâmetro a mais (rótulo do erro de data anterior ao deploy).
drop function if exists public._resolve_added_on(text, jsonb, text, text, text, date, date);

create or replace function public._resolve_added_on(
  p_explicit text,
  p_previous jsonb,
  p_kind text,
  p_key text,
  p_deployed_on date,
  p_default date
)
returns date
language plpgsql
stable
set search_path = ''
as $$
declare
  v_on date;
begin
  if nullif(btrim(p_explicit), '') is not null then
    return p_explicit::date;
  end if;

  v_on := (p_previous -> p_kind ->> p_key)::date;
  if v_on is null then
    return p_default;
  end if;
  -- O que tinha entrado junto com o deploy acompanha a data dele se ela mudar.
  if v_on = (p_previous ->> 'deployed_on')::date then
    return p_deployed_on;
  end if;
  return v_on;
end;
$$;

-- ============================================================
-- 3. Gravação dos filhos do deploy, agora com a data de entrada
-- p._previous (só na edição) traz as datas que já estavam gravadas: {deployed_on, prs: {url: data}, commits: {sha: data}, tasks: {chave: data}}.
-- ============================================================
create or replace function public._insert_deployment_children(p_id uuid, p_org uuid, p jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_project uuid := (p ->> 'project_id')::uuid;
  v_replace boolean := coalesce(p ->> 'link_mode', 'replace') = 'replace';
  v_previous jsonb := p -> '_previous';
  v_deployed_on date;
  v_default date;
  v_item jsonb;
  v_key text;
  v_ref uuid;
  v_tasks text[];
  v_no_task boolean;
  v_on date;
  v_task_keys text[] := '{}';
  v_task_ons date[] := '{}';
begin
  select deployed_on into v_deployed_on from public.deployments where id = p_id;
  -- Deploy novo: tudo sobe na data dele. Deploy já registrado: o que chega agora subiu hoje.
  v_default := case
    when v_previous is null then v_deployed_on
    else greatest(v_deployed_on, (now() at time zone 'America/Sao_Paulo')::date)
  end;

  for v_item in select value from jsonb_array_elements(coalesce(p -> 'pull_requests', '[]'::jsonb)) loop
    v_tasks := array(select jsonb_array_elements_text(coalesce(v_item -> 'tasks', '[]'::jsonb)));
    v_no_task := cardinality(v_tasks) = 0 and coalesce((v_item ->> 'no_task')::boolean, false);

    insert into public.pull_requests as pr (org_id, project_id, url, number, description, no_task)
    values (p_org, v_project, v_item ->> 'url', nullif(v_item ->> 'number', '')::integer, nullif(btrim(v_item ->> 'description'), ''), v_no_task)
    on conflict (project_id, url) do update set
      number = coalesce(excluded.number, pr.number),
      description = case when v_replace then excluded.description else coalesce(pr.description, excluded.description) end,
      no_task = case when v_replace then excluded.no_task else pr.no_task or excluded.no_task end
    returning id into v_ref;

    if v_replace then
      delete from public.pull_request_tasks where pull_request_id = v_ref;
    end if;
    insert into public.pull_request_tasks (pull_request_id, org_id, task_key)
    select v_ref, p_org, t from unnest(v_tasks) as t
    on conflict do nothing;
    update public.pull_requests set no_task = false
    where id = v_ref and no_task and exists (select 1 from public.pull_request_tasks where pull_request_id = v_ref);

    v_on := public._resolve_added_on(
      v_item ->> 'added_on', v_previous, 'prs', v_item ->> 'url', v_deployed_on, v_default
    );
    insert into public.deployment_pull_requests (deployment_id, org_id, pull_request_id, has_metadata_import, metadata_import_path, added_on)
    values (
      p_id, p_org, v_ref,
      coalesce((v_item ->> 'has_metadata_import')::boolean, false),
      case when coalesce((v_item ->> 'has_metadata_import')::boolean, false) then nullif(btrim(v_item ->> 'metadata_import_path'), '') end,
      v_on
    )
    on conflict do nothing;
    v_task_keys := v_task_keys || v_tasks;
    v_task_ons := v_task_ons || coalesce(array_fill(v_on, array[cardinality(v_tasks)]), '{}');
  end loop;

  for v_item in select value from jsonb_array_elements(coalesce(p -> 'commits', '[]'::jsonb)) loop
    v_tasks := array(select jsonb_array_elements_text(coalesce(v_item -> 'tasks', '[]'::jsonb)));
    v_no_task := cardinality(v_tasks) = 0 and coalesce((v_item ->> 'no_task')::boolean, false);

    insert into public.commits as c (org_id, project_id, sha, description, no_task)
    values (p_org, v_project, lower(v_item ->> 'sha'), nullif(btrim(v_item ->> 'description'), ''), v_no_task)
    on conflict (project_id, sha) do update set
      description = case when v_replace then excluded.description else coalesce(c.description, excluded.description) end,
      no_task = case when v_replace then excluded.no_task else c.no_task or excluded.no_task end
    returning id into v_ref;

    if v_replace then
      delete from public.commit_tasks where commit_id = v_ref;
    end if;
    insert into public.commit_tasks (commit_id, org_id, task_key)
    select v_ref, p_org, t from unnest(v_tasks) as t
    on conflict do nothing;
    update public.commits set no_task = false
    where id = v_ref and no_task and exists (select 1 from public.commit_tasks where commit_id = v_ref);

    v_on := public._resolve_added_on(
      v_item ->> 'added_on', v_previous, 'commits', lower(v_item ->> 'sha'), v_deployed_on, v_default
    );
    insert into public.deployment_commits (deployment_id, org_id, commit_id, cherry_pick, added_on)
    values (p_id, p_org, v_ref, coalesce((v_item ->> 'cherry_pick')::boolean, false), v_on)
    on conflict do nothing;
    v_task_keys := v_task_keys || v_tasks;
    v_task_ons := v_task_ons || coalesce(array_fill(v_on, array[cardinality(v_tasks)]), '{}');
  end loop;

  -- Task que veio por PR/commit herda a data deles; as demais (linha só de task, nome de branch) usam a informada ou a regra padrão.
  for v_key in select jsonb_array_elements_text(coalesce(p -> 'tasks', '[]'::jsonb)) loop
    if v_key = any (v_task_keys) and nullif(btrim(p -> 'task_added_on' ->> v_key), '') is null then
      continue;
    end if;
    v_task_keys := v_task_keys || v_key;
    v_task_ons := v_task_ons || public._resolve_added_on(p -> 'task_added_on' ->> v_key, v_previous, 'tasks', v_key, v_deployed_on, v_default);
  end loop;

  -- A task entra no deploy na data do primeiro PR, commit ou linha que a trouxe.
  insert into public.deployment_tasks (deployment_id, org_id, task_key, added_on)
  select p_id, p_org, k, min(o)
  from unnest(v_task_keys, v_task_ons) as u(k, o)
  group by k
  on conflict do nothing;
end;
$$;

-- Edição: guarda as datas que já estavam gravadas antes de refazer os filhos.
create or replace function public.save_deployment(p_org uuid, p_id uuid, p jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_previous jsonb;
begin
  if p_id is null then
    return public._insert_deployment(p_org, p - '_previous', null);
  end if;

  select jsonb_build_object(
    'deployed_on', d.deployed_on,
    'prs', coalesce((
      select jsonb_object_agg(pr.url, l.added_on)
      from public.deployment_pull_requests l
      join public.pull_requests pr on pr.id = l.pull_request_id
      where l.deployment_id = d.id
    ), '{}'::jsonb),
    'commits', coalesce((
      select jsonb_object_agg(c.sha, l.added_on)
      from public.deployment_commits l
      join public.commits c on c.id = l.commit_id
      where l.deployment_id = d.id
    ), '{}'::jsonb),
    'tasks', coalesce((
      select jsonb_object_agg(t.task_key, t.added_on)
      from public.deployment_tasks t
      where t.deployment_id = d.id
    ), '{}'::jsonb)
  )
  into v_previous
  from public.deployments d
  where d.id = p_id and d.org_id = p_org;

  update public.deployments set
    project_id = (p ->> 'project_id')::uuid,
    code_version = btrim(p ->> 'code_version'),
    branch = nullif(btrim(p ->> 'branch'), ''),
    environment = (p ->> 'environment')::public.deploy_environment,
    deployed_on = (p ->> 'deployed_on')::date,
    sprint = nullif(btrim(p ->> 'sprint'), ''),
    type = coalesce(nullif(p ->> 'type', ''), 'release')::public.deploy_type,
    source_branch = nullif(btrim(p ->> 'source_branch'), ''),
    merged_branches = coalesce(array(select jsonb_array_elements_text(coalesce(p -> 'merged_branches', '[]'::jsonb))), '{}'),
    notes = nullif(btrim(p ->> 'notes'), '')
  where id = p_id and org_id = p_org
  returning id into v_id;

  if v_id is null then
    raise exception 'Deploy não encontrado.' using errcode = 'P0002';
  end if;

  delete from public.deployment_tasks where deployment_id = v_id;
  delete from public.deployment_pull_requests where deployment_id = v_id;
  delete from public.deployment_commits where deployment_id = v_id;
  perform public._insert_deployment_children(v_id, p_org, p || jsonb_build_object('_previous', v_previous));
  return v_id;
end;
$$;

-- Importação: deploy sempre novo, então ninguém traz datas anteriores.
create or replace function public.import_deployments(p_org uuid, p_file_name text, p_rows jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_batch uuid;
  v_row jsonb;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Nenhuma linha para importar.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 5000 then
    raise exception 'Máximo de 5000 linhas por importação.' using errcode = '54000';
  end if;

  insert into public.import_batches (org_id, file_name, row_count)
  values (p_org, left(btrim(p_file_name), 200), jsonb_array_length(p_rows))
  returning id into v_batch;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    perform public._insert_deployment(p_org, v_row - '_previous', v_batch);
  end loop;

  return v_batch;
end;
$$;

-- ============================================================
-- 4. Vínculo posterior: a task entra em cada deploy na data em que o PR/commit entrou nele
-- ============================================================
create or replace function public.link_pull_request(p_id uuid, p_tasks text[], p_no_task boolean, p_description text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_org uuid;
begin
  select org_id into v_org from public.pull_requests where id = p_id;
  if v_org is null then
    raise exception 'PR não encontrado.' using errcode = 'P0002';
  end if;

  update public.pull_requests
  set no_task = coalesce(cardinality(p_tasks), 0) = 0 and p_no_task,
      description = coalesce(nullif(btrim(p_description), ''), description)
  where id = p_id;

  delete from public.pull_request_tasks where pull_request_id = p_id;
  insert into public.pull_request_tasks (pull_request_id, org_id, task_key)
  select p_id, v_org, t from unnest(coalesce(p_tasks, '{}')) as t
  on conflict do nothing;

  insert into public.deployment_tasks (deployment_id, org_id, task_key, added_on)
  select dp.deployment_id, v_org, t, dp.added_on
  from public.deployment_pull_requests dp
  cross join unnest(coalesce(p_tasks, '{}')) as t
  where dp.pull_request_id = p_id
  on conflict do nothing;
end;
$$;

create or replace function public.link_commit(p_id uuid, p_tasks text[], p_no_task boolean, p_description text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_org uuid;
begin
  select org_id into v_org from public.commits where id = p_id;
  if v_org is null then
    raise exception 'Commit não encontrado.' using errcode = 'P0002';
  end if;

  update public.commits
  set no_task = coalesce(cardinality(p_tasks), 0) = 0 and p_no_task,
      description = coalesce(nullif(btrim(p_description), ''), description)
  where id = p_id;

  delete from public.commit_tasks where commit_id = p_id;
  insert into public.commit_tasks (commit_id, org_id, task_key)
  select p_id, v_org, t from unnest(coalesce(p_tasks, '{}')) as t
  on conflict do nothing;

  insert into public.deployment_tasks (deployment_id, org_id, task_key, added_on)
  select dc.deployment_id, v_org, t, dc.added_on
  from public.deployment_commits dc
  cross join unnest(coalesce(p_tasks, '{}')) as t
  where dc.commit_id = p_id
  on conflict do nothing;
end;
$$;

-- ============================================================
-- 5. Resumos: a primeira subida usa a data de entrada; a última considera também a data de cada deploy (itens herdados de outro deploy)
-- ============================================================
create or replace view public.task_deploy_summary
with (security_invoker = true)
as
select
  t.org_id,
  d.project_id,
  t.task_key,
  min(t.added_on) filter (where d.environment = 'staging') as first_staging_on,
  min(t.added_on) filter (where d.environment = 'production') as first_production_on,
  count(*) filter (where d.environment = 'staging') as staging_deploys,
  count(*) filter (where d.environment = 'production') as production_deploys,
  max(greatest(t.added_on, d.deployed_on)) as last_deployed_on
from public.deployment_tasks t
join public.deployments d on d.id = t.deployment_id
group by t.org_id, d.project_id, t.task_key;

create or replace view public.pull_request_summary
with (security_invoker = true)
as
select
  pr.id,
  pr.org_id,
  pr.project_id,
  pr.url,
  pr.number,
  pr.description,
  pr.no_task,
  coalesce((select array_agg(t.task_key order by t.task_key) from public.pull_request_tasks t where t.pull_request_id = pr.id), '{}') as tasks,
  case
    when exists (select 1 from public.pull_request_tasks t where t.pull_request_id = pr.id) then 'linked'
    when pr.no_task then 'no_task'
    else 'pending'
  end as link_status,
  min(dp.added_on) filter (where d.environment = 'staging') as first_staging_on,
  min(dp.added_on) filter (where d.environment = 'production') as first_production_on,
  count(d.id) filter (where d.environment = 'staging') as staging_deploys,
  count(d.id) filter (where d.environment = 'production') as production_deploys,
  max(greatest(dp.added_on, d.deployed_on)) as last_deployed_on
from public.pull_requests pr
left join public.deployment_pull_requests dp on dp.pull_request_id = pr.id
left join public.deployments d on d.id = dp.deployment_id
group by pr.id;

create or replace view public.commit_summary
with (security_invoker = true)
as
select
  c.id,
  c.org_id,
  c.project_id,
  c.sha,
  c.description,
  c.no_task,
  coalesce((select array_agg(t.task_key order by t.task_key) from public.commit_tasks t where t.commit_id = c.id), '{}') as tasks,
  case
    when exists (select 1 from public.commit_tasks t where t.commit_id = c.id) then 'linked'
    when c.no_task then 'no_task'
    else 'pending'
  end as link_status,
  min(dc.added_on) filter (where d.environment = 'staging') as first_staging_on,
  min(dc.added_on) filter (where d.environment = 'production') as first_production_on,
  max(greatest(dc.added_on, d.deployed_on)) as last_deployed_on
from public.commits c
left join public.deployment_commits dc on dc.commit_id = c.id
left join public.deployments d on d.id = dc.deployment_id
group by c.id;

-- ============================================================
-- 6. Grants explícitos (os das tabelas já cobrem as colunas novas; create or replace mantém os das funções e views)
-- ============================================================
revoke execute on function public._resolve_added_on(text, jsonb, text, text, date, date) from public, anon;
grant execute on function public._resolve_added_on(text, jsonb, text, text, date, date) to authenticated;
grant execute on function public._insert_deployment_children(uuid, uuid, jsonb) to authenticated;
grant execute on function public.save_deployment(uuid, uuid, jsonb) to authenticated;
grant execute on function public.import_deployments(uuid, text, jsonb) to authenticated;
grant execute on function public.link_pull_request(uuid, text[], boolean, text) to authenticated;
grant execute on function public.link_commit(uuid, text[], boolean, text) to authenticated;
grant select on public.task_deploy_summary, public.pull_request_summary, public.commit_summary to authenticated;
