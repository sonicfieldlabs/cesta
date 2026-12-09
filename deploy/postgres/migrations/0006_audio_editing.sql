alter table cesta.audio_assets
add column edit_recipe_id uuid;

create table cesta.edit_recipes (
  id uuid primary key,
  family_id uuid not null,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  source_asset_id uuid not null references cesta.audio_assets(id) on delete restrict,
  previous_version_id uuid references cesta.edit_recipes(id) on delete restrict,
  version integer not null check (version > 0),
  name text not null check (length(btrim(name)) > 0),
  operations jsonb not null,
  output jsonb not null,
  created_by_user_id uuid not null references cesta.users(id) on delete restrict,
  created_at timestamptz not null,
  unique (family_id, version)
);

alter table cesta.audio_assets
add constraint audio_assets_edit_recipe_id_fkey
foreign key (edit_recipe_id) references cesta.edit_recipes(id) on delete restrict;

create index edit_recipes_item_id_idx on cesta.edit_recipes (item_id, family_id, version);
create index edit_recipes_project_id_idx on cesta.edit_recipes (project_id);
create index edit_recipes_source_asset_id_idx on cesta.edit_recipes (source_asset_id);
create index audio_assets_edit_recipe_id_idx on cesta.audio_assets (edit_recipe_id)
where edit_recipe_id is not null;

grant select, insert, update, delete on cesta.edit_recipes to cesta_api;
grant select on cesta.edit_recipes to cesta_worker;
grant update on cesta.items, cesta.item_private_records to cesta_worker;
grant insert on cesta.audio_assets, cesta.asset_objects to cesta_worker;

alter table cesta.edit_recipes enable row level security;
alter table cesta.edit_recipes force row level security;

create policy edit_recipes_member_select on cesta.edit_recipes
for select to cesta_api
using (cesta.is_project_member(project_id));

create policy edit_recipes_member_write on cesta.edit_recipes
for all to cesta_api
using (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = edit_recipes.item_id)
)
with check (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = edit_recipes.item_id)
);

create policy edit_recipes_worker_select on cesta.edit_recipes
for select to cesta_worker using (true);

create policy items_worker_update on cesta.items
for update to cesta_worker using (true) with check (true);

create policy private_items_worker_update on cesta.item_private_records
for update to cesta_worker using (true) with check (true);

create policy audio_assets_worker_insert on cesta.audio_assets
for insert to cesta_worker with check (true);

create policy asset_objects_worker_insert on cesta.asset_objects
for insert to cesta_worker with check (true);
