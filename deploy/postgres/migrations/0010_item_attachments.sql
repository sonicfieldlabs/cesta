-- Hosted Media Attachments (Phase 4). The attachment record (caption, visibility, order) lives in
-- the Item aggregate; this table maps each attachment to its content-addressed object so reads
-- can be permission-checked like Asset originals. Images are stored without their EXIF/XMP
-- blocks (see packages/server/src/attachments.ts).

create table cesta.attachment_objects (
  attachment_id uuid primary key,
  item_id uuid not null references cesta.items(id) on delete cascade,
  project_id uuid not null references cesta.projects(id) on delete cascade,
  owner_user_id uuid not null references cesta.users(id) on delete restrict,
  object_key text not null check (object_key like 'objects/sha256/%'),
  original_filename text not null check (length(original_filename) between 1 and 1024),
  mime_type text not null
    check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  file_size_bytes bigint not null check (file_size_bytes between 1 and 26214400),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null
);

create index attachment_objects_item_id_idx on cesta.attachment_objects (item_id);
create index attachment_objects_project_id_idx on cesta.attachment_objects (project_id);
create index attachment_objects_owner_user_id_idx on cesta.attachment_objects (owner_user_id);

alter table cesta.attachment_objects enable row level security;
alter table cesta.attachment_objects force row level security;

grant select, insert, update, delete on cesta.attachment_objects to cesta_api;

create policy attachment_objects_sensitive_select on cesta.attachment_objects
for select to cesta_api
using (cesta.can_read_sensitive(project_id, owner_user_id));

create policy attachment_objects_sensitive_write on cesta.attachment_objects
for all to cesta_api
using (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = attachment_objects.item_id)
)
with check (
  (select cesta.can_write_item(items.project_id, items.owner_user_id, items.status)
   from cesta.items where items.id = attachment_objects.item_id)
);

-- Public reads: the Item is published, public and allows publication, and the attachment is in
-- its public projection (which lists only attachments whose own visibility is public).
create policy attachment_objects_public_select on cesta.attachment_objects
for select to cesta_api
using (
  exists (
    select 1
    from cesta.items
    where items.id = attachment_objects.item_id
      and items.status = 'published'
      and items.visibility = 'public'
      and items.deleted_at is null
      and items.public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
      and items.public_projection -> 'attachments' @> jsonb_build_array(
        jsonb_build_object('id', 'urn:uuid:' || attachment_objects.attachment_id::text)
      )
  )
);
