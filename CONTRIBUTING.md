# Contributing

Cesta welcomes carefully scoped contributions to schemas, accessibility, translations,
metadata mappings, fixtures, adapters, and documentation.

1. Read the product invariants in `README.md`, `docs/architecture/overview.md`, and `docs/adr`.
2. Keep audio and Listening Records distinct.
3. Never modify or replace an original Asset in place.
4. Keep exact and public geometry separate.
5. Update domain types, schema, serializer, importer, UI, tests, and documentation together when
   a contract changes.
6. Run `pnpm check` before submitting a change.

Do not include private recordings, personal locations, credentials, or unlicensed media in test
fixtures. Use synthetic or explicitly redistributable material and record its provenance.
