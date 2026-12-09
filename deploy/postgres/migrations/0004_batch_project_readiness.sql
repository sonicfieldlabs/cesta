create table cesta.metadata_templates (
  id uuid primary key,
  project_id uuid not null unique references cesta.projects(id) on delete cascade,
  name jsonb not null check (
    jsonb_typeof(name) = 'object'
    and length(trim(coalesce(name ->> 'en', ''))) > 0
    and length(trim(coalesce(name ->> 'es', ''))) > 0
  ),
  template jsonb not null check (
    jsonb_typeof(template) = 'object'
    and jsonb_typeof(template -> 'fields') = 'array'
  ),
  created_by_user_id uuid not null references cesta.users(id) on delete restrict,
  revision bigint not null check (revision > 0),
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create index metadata_templates_created_by_user_id_idx
on cesta.metadata_templates (created_by_user_id);

create table cesta.activities (
  id uuid primary key,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  title jsonb not null check (
    jsonb_typeof(title) = 'object'
    and (length(trim(coalesce(title ->> 'en', ''))) > 0 or length(trim(coalesce(title ->> 'es', ''))) > 0)
  ),
  starts_at timestamptz,
  ends_at timestamptz,
  municipality text,
  default_tags text[] not null default '{}',
  default_visibility text not null check (
    default_visibility in ('private', 'project', 'link', 'public', 'restricted')
  ),
  aggregate jsonb not null check (jsonb_typeof(aggregate) = 'object'),
  created_by_user_id uuid not null references cesta.users(id) on delete restrict,
  revision bigint not null check (revision > 0),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  check (ends_at is null or starts_at is null or ends_at >= starts_at)
);

create index activities_project_updated_idx
on cesta.activities (project_id, updated_at desc, id);
create index activities_created_by_user_id_idx
on cesta.activities (created_by_user_id);
create index activities_project_municipality_idx
on cesta.activities (project_id, municipality)
where municipality is not null;

alter table cesta.items
add constraint items_activity_id_fkey
foreign key (activity_id) references cesta.activities(id) on delete set null
not valid;

create index items_project_incomplete_idx
on cesta.items (project_id, updated_at desc, id)
where deleted_at is null and status in ('draft', 'submitted');

create index processing_jobs_failed_idx
on cesta.processing_jobs (project_id, completed_at desc, id)
where state = 'failed';

grant select, insert, update on cesta.metadata_templates, cesta.activities to cesta_api;
grant update on cesta.processing_jobs to cesta_api;

alter table cesta.metadata_templates enable row level security;
alter table cesta.activities enable row level security;
alter table cesta.metadata_templates force row level security;
alter table cesta.activities force row level security;

create policy metadata_templates_member_select on cesta.metadata_templates
for select to cesta_api
using (cesta.is_project_member(project_id));
create policy metadata_templates_coordinator_insert on cesta.metadata_templates
for insert to cesta_api
with check (
  created_by_user_id = cesta.current_user_id()
  and cesta.project_role(project_id) in ('administrator', 'coordinator')
);
create policy metadata_templates_coordinator_update on cesta.metadata_templates
for update to cesta_api
using (cesta.project_role(project_id) in ('administrator', 'coordinator'))
with check (cesta.project_role(project_id) in ('administrator', 'coordinator'));

create policy activities_member_select on cesta.activities
for select to cesta_api
using (cesta.is_project_member(project_id));
create policy activities_staff_insert on cesta.activities
for insert to cesta_api
with check (
  created_by_user_id = cesta.current_user_id()
  and cesta.is_project_staff(project_id)
);
create policy activities_staff_update on cesta.activities
for update to cesta_api
using (cesta.is_project_staff(project_id))
with check (cesta.is_project_staff(project_id));

create policy jobs_staff_retry on cesta.processing_jobs
for update to cesta_api
using (state = 'failed' and cesta.is_project_staff(project_id))
with check (state = 'queued' and cesta.is_project_staff(project_id));
