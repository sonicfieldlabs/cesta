-- Service-wide operational counters only. No user, file, location or job identifiers.
create table cesta.operations (
  singleton boolean primary key default true check (singleton),
  backup_at timestamptz,
  checksum_failures bigint not null default 0
);
insert into cesta.operations default values;
revoke all on cesta.operations from public, cesta_api, cesta_worker;
