create index items_public_project_idx
on cesta.items (project_id, updated_at desc, id)
where status = 'published'
  and visibility = 'public'
  and deleted_at is null
  and public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb;

create index audio_assets_public_derivatives_idx
on cesta.audio_assets (item_id, id)
where ingest_status = 'ready' and role in ('web_preview', 'excerpt');

create policy projects_public_select on cesta.projects
for select to cesta_api
using (
  exists (
    select 1
    from cesta.items
    where items.project_id = projects.id
      and items.status = 'published'
      and items.visibility = 'public'
      and items.deleted_at is null
      and items.public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
  )
);

create policy audio_assets_public_select on cesta.audio_assets
for select to cesta_api
using (
  ingest_status = 'ready'
  and role in ('web_preview', 'excerpt')
  and exists (
    select 1
    from cesta.items
    where items.id = audio_assets.item_id
      and items.status = 'published'
      and items.visibility = 'public'
      and items.deleted_at is null
      and items.public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
  )
);

create policy asset_objects_public_select on cesta.asset_objects
for select to cesta_api
using (
  exists (
    select 1
    from cesta.audio_assets
    join cesta.items on items.id = audio_assets.item_id
    where audio_assets.id = asset_objects.asset_id
      and audio_assets.ingest_status = 'ready'
      and audio_assets.role in ('web_preview', 'excerpt')
      and items.status = 'published'
      and items.visibility = 'public'
      and items.deleted_at is null
      and items.public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
  )
);
