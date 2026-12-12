-- A review is valid only for one template and Item revision. Legacy rows fail
-- closed until individually reviewed, without rewriting any source records.
alter table cesta.items
  add column reviewed_template_revision bigint,
  add column reviewed_item_revision bigint;

create function cesta.current_publication_review(requested_project uuid, reviewed_revision bigint)
returns boolean language sql stable strict security definer set search_path = ''
as $$
  select exists (select 1 from cesta.metadata_templates
    where project_id = requested_project and revision = reviewed_revision)
$$;
revoke all on function cesta.current_publication_review(uuid, bigint) from public;
grant execute on function cesta.current_publication_review(uuid, bigint) to cesta_api;

alter policy items_read on cesta.items using (
  (status = 'published' and visibility = 'public' and deleted_at is null
    and reviewed_item_revision = revision
    and public_projection @> '{"rights":{"publicationAllowed":true}}'::jsonb
    and cesta.current_publication_review(project_id, reviewed_template_revision))
  or cesta.can_read_sensitive(project_id, owner_user_id)
  or (visibility = 'project' and cesta.is_project_member(project_id))
);
