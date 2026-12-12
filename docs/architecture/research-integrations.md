# Research integrations

Cesta's research layer adds bounded exchange and extension contracts. It does not make an agent service,
network connection, or plugin runtime part of Cesta's core.

## Acousmata adapter

`@cesta/integrations` maps one Cesta Listening Record to an Akousma 1.6.0 envelope under the producer
namespace `cesta.listening` and contract `cesta/listening-record/v1.0`. The embedded payload retains
the Cesta record ID, actor kind, target and fragment selector, language, visibility, explicit
epistemic categories, statements, annotations, method, context, and agent provenance.

Import stores the complete incoming envelope at `customFields['cesta:akousmaSource']`. Unknown
extensions remain in the private record. Export builds a new envelope without copying that
raw source or local media paths. A missing or mismatched source can leave a record attached
to the Item without an Asset reference. Human revisions must follow the current local head. Only recognized Cesta
epistemic values are promoted into typed statements; an unknown value is retained in the source
envelope and is not converted to `undetermined`. Agent and hybrid records require either a selected
Agent Identity or sufficient imported execution provenance.

Location export is `omit` by default. Callers must explicitly request `exact` or `public`; the
adapter never silently substitutes one for the other. Public scope omits accuracy, altitude
and the private label. An explicit public point may still be precise. Consent status is mapped conservatively:
restricted or non-publishable material exports as restricted, while other Cesta states remain
unknown rather than being upgraded to owned, licensed, or public domain.

## Agent identity and processing policy

An optional `AgentIdentity` associates a machine listener with one Workspace, Project, and Actor.
It records provider/runtime, model and version, harness, responsible user or policy, declared
capabilities, enabled state, and revision. This is attribution, not authentication.

`ResearchIntegrationPolicy` is Project-scoped and deny-by-default. External processing requires
all of the following:

1. the Project switch is enabled;
2. the Agent Identity is enabled and allowlisted;
3. both Agent and Project allow the requested capability;
4. any runtime allowlist matches;
5. the Item permits machine processing when that safeguard is enabled.

The standalone schemas in `schemas/json-schema` are portable contracts. Hosted persistence and an
administrative settings UI are intentionally not implied by this prototype.

## MCP/API prototype

The API exposes authenticated `POST /api/v1/research/mcp`. It follows the stateless 2026-07-28 MCP
shape implemented by `CestaMcpPrototype`: `server/discover`, `tools/list`, and `tools/call`. The
declared research tools are:

- `cesta.get_item`
- `cesta.search_items`
- `cesta.create_listening_record`
- `cesta.attach_annotation`
- `cesta.list_project_vocabularies`
- `cesta.export_record`

The default API host returns an empty tool list. A deployment may inject a host only after binding
the bearer credential to an Agent Identity, resolving a Project policy, applying normal Cesta role
and privacy projections, checking Item machine-processing permission, and writing an audit event.
The adapter validates capabilities, tool arguments and identifiers before dispatch. Host calls
receive an abort signal and a 30-second deadline. A host must honor cancellation before
committing a write. See the [integration matrix](../operations/hosted-qualification.md#optional-integration-boundaries).

## Plugin interface proposal

`CestaPluginManifest` declares API version, identifier, semantic version, extension kinds,
execution mode, permissions, and entrypoint. Kinds cover extractors, analyzers, renderers, listening
adapters, exporters, and publication targets. Permissions distinguish metadata, derivatives,
original audio, record writes, derivative writes, and network access.

The registry validates declarations and installs every entry disabled. An external execution mode
must request `network_access`. There is deliberately no dynamic import, subprocess launch, network
client, secret store, or automatic enablement.
