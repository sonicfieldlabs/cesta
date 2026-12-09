# ADR-011: External research processing is explicit

## Status

Accepted.

## Context

Cesta needs to exchange Listening Records with research systems without turning machine access
into an implicit property of archive membership. An agent may read sensitive metadata or audio,
create claims, or attach analysis. Those actions require different authority from ordinary local
cataloging, and machine-produced accounts must not be presented as human testimony.

## Decision

External processing is disabled by default. Enabling it is a revisioned Project decision that
allowlists Agent Identities, capabilities, and optionally runtimes. An Item is eligible only when
its rights record permits machine processing whenever the Project policy requires that check.

An Agent Identity names its Actor, runtime/provider, model and version, harness, declared
capabilities, and responsible human or Project policy. Every agent or hybrid Listening Record
retains execution provenance. Human, collective, agent, and hybrid records coexist as independent
records; importing or generating one never replaces another.

The Acousmata bridge is an adapter, not a core dependency. It reads and writes the current Akousma
envelope while preserving unknown source fields, explicit epistemic categories, target selectors,
and permission-sensitive location scope. Cesta's stateless MCP endpoint advertises no tools unless
an authenticated host binds an enabled policy and Agent Identity. Plugin manifests are declarations
only: registration does not load or execute code, and registrations start disabled.

## Consequences

- Offline capture, cataloging, listening, editing, mapping, and export work with no agent runtime.
- Revoking the Project switch immediately removes research-tool capabilities without changing core
  records.
- Deployments must implement credential-to-Agent binding and audit before enabling the MCP host.
- Dynamic plugin loading, remote execution, secret brokering, quotas, and consent-withdrawal
  propagation remain future security work.
