-- Include resumable parts, but never orphans or already consumed staging files.
set row_security = off;
select to_regclass('cesta.attachment_objects') is not null as attachments \gset
\if :attachments
  \set attachment_sql 'union all select sha256, object_key from cesta.attachment_objects'
\else
  \set attachment_sql ''
\endif
select distinct (digest || '  ' || object_key) collate "C" as line from (
  select a.sha256 as digest, o.object_key from cesta.asset_objects o
    join cesta.audio_assets a on a.id = o.asset_id
  :attachment_sql
  union all select right(peaks,64), peaks from (
    select aggregate #>> '{customFields,cesta:derivatives,waveform_peaks}' as peaks
    from cesta.item_private_records
    union all
    select asset_entry.value ->> 'waveform_peaks' as peaks
    from cesta.item_private_records,
      jsonb_each(coalesce(aggregate #> '{customFields,cesta:derivatives,byAsset}', '{}'::jsonb)) as asset_entry
  ) waveform where peaks is not null
  union all select p.sha256, p.object_key from cesta.upload_parts p
    join cesta.uploads u on u.id = p.upload_id where u.state in ('pending', 'uploading')
) refs order by line;
