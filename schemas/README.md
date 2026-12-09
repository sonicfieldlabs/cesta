# Cesta schemas

Cesta publishes portable JSON Schema 2020-12 contracts under `json-schema/`. The canonical
namespace for version 0.1.0 is:

`https://labs.sonicfield.org/cesta/schemas/0.1.0/`

The Item sidecar is the portable serialization of an Item aggregate. It keeps Audio Assets,
Capture Events, Listening Records, Annotations, role-bearing Locations, rights, provenance,
stable IDs, revisions, and timestamps together without embedding source audio.

Files ending in `.valid.json` under `examples/` are executable documentation: the schema test
suite validates every example in CI. Schema changes require a migration note and must preserve
explicit field provenance and the distinction between capture and listening contexts.
