-- Allow media-only Items in the hosted store (Phase 4). The domain and the JSON schema already
-- accept derivedKind 'media'; the original check in 0001 did not, so such Items failed to save.

alter table cesta.items drop constraint if exists items_derived_kind_check;
alter table cesta.items add constraint items_derived_kind_check
  check (derived_kind is null or derived_kind in ('recording', 'listening', 'media', 'mixed'));
