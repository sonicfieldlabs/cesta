import { createStableId } from './ids.js'
import { DomainInvariantError } from './invariants.js'
import type {
  AgentIdentity,
  AgentProvenance,
  Item,
  ResearchCapability,
  ResearchIntegrationPolicy,
  StableId,
} from './types.js'

const capabilities = new Set<ResearchCapability>([
  'get_item',
  'search_items',
  'create_listening_record',
  'attach_annotation',
  'list_project_vocabularies',
  'export_record',
])

function nonEmpty(value: string, field: string, issues: string[]) {
  if (!value.trim()) issues.push(`${field} must not be empty.`)
}

export function assertValidAgentIdentity(identity: AgentIdentity): AgentIdentity {
  const issues: string[] = []
  nonEmpty(identity.displayName, 'Agent display name', issues)
  nonEmpty(identity.providerOrRuntime, 'Agent provider or runtime', issues)
  nonEmpty(identity.model, 'Agent model', issues)
  nonEmpty(identity.modelVersion, 'Agent model version', issues)
  nonEmpty(identity.harness, 'Agent harness', issues)
  nonEmpty(identity.responsiblePolicy, 'Agent responsible policy', issues)
  if (identity.revision < 1 || !Number.isSafeInteger(identity.revision)) {
    issues.push('Agent identity revision must be a positive integer.')
  }
  if (new Set(identity.capabilities).size !== identity.capabilities.length) {
    issues.push('Agent identity capabilities must be unique.')
  }
  for (const capability of identity.capabilities) {
    if (!capabilities.has(capability)) issues.push(`Unsupported research capability ${capability}.`)
  }
  if (issues.length) throw new DomainInvariantError('Invalid Agent Identity.', issues)
  return identity
}

export function createAgentIdentity(
  input: Omit<AgentIdentity, 'id' | 'createdAt' | 'updatedAt' | 'revision'>,
  now = new Date(),
): AgentIdentity {
  const timestamp = now.toISOString()
  return assertValidAgentIdentity({
    ...structuredClone(input),
    id: createStableId(now.getTime()),
    displayName: input.displayName.trim(),
    providerOrRuntime: input.providerOrRuntime.trim(),
    model: input.model.trim(),
    modelVersion: input.modelVersion.trim(),
    harness: input.harness.trim(),
    responsiblePolicy: input.responsiblePolicy.trim(),
    capabilities: [...new Set(input.capabilities)],
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: 1,
  })
}

export function createDisabledResearchPolicy(
  projectId: StableId,
  updatedByUserId: StableId,
  now = new Date(),
): ResearchIntegrationPolicy {
  return {
    projectId,
    externalProcessingEnabled: false,
    allowedAgentIds: [],
    allowedCapabilities: [],
    allowedRuntimes: [],
    requireItemMachineProcessingPermission: true,
    updatedByUserId,
    updatedAt: now.toISOString(),
    revision: 1,
  }
}

export function assertValidResearchPolicy(
  policy: ResearchIntegrationPolicy,
): ResearchIntegrationPolicy {
  const issues: string[] = []
  if (policy.revision < 1 || !Number.isSafeInteger(policy.revision)) {
    issues.push('Research integration policy revision must be a positive integer.')
  }
  if (new Set(policy.allowedAgentIds).size !== policy.allowedAgentIds.length) {
    issues.push('Allowed Agent IDs must be unique.')
  }
  if (new Set(policy.allowedCapabilities).size !== policy.allowedCapabilities.length) {
    issues.push('Allowed research capabilities must be unique.')
  }
  if (new Set(policy.allowedRuntimes).size !== policy.allowedRuntimes.length) {
    issues.push('Allowed runtimes must be unique.')
  }
  for (const capability of policy.allowedCapabilities) {
    if (!capabilities.has(capability)) issues.push(`Unsupported research capability ${capability}.`)
  }
  if (issues.length) throw new DomainInvariantError('Invalid research integration policy.', issues)
  return policy
}

export function assertExternalProcessingAllowed(input: {
  policy: ResearchIntegrationPolicy
  agent: AgentIdentity
  capability: ResearchCapability
  item?: Item
}): void {
  const { policy, agent, capability, item } = input
  const issues: string[] = []
  if (!policy.externalProcessingEnabled) issues.push('External processing is disabled.')
  if (!agent.enabled) issues.push(`Agent ${agent.id} is disabled.`)
  if (agent.projectId !== policy.projectId)
    issues.push('Agent and policy belong to different Projects.')
  if (!policy.allowedAgentIds.includes(agent.id))
    issues.push('Agent is not allowed by Project policy.')
  if (!agent.capabilities.includes(capability)) issues.push(`Agent does not declare ${capability}.`)
  if (!policy.allowedCapabilities.includes(capability)) {
    issues.push(`Project policy does not allow ${capability}.`)
  }
  if (
    policy.allowedRuntimes.length > 0 &&
    !policy.allowedRuntimes.includes(agent.providerOrRuntime)
  ) {
    issues.push(`Runtime ${agent.providerOrRuntime} is not allowlisted.`)
  }
  if (
    item &&
    policy.requireItemMachineProcessingPermission &&
    !item.rights.machineProcessingAllowed
  ) {
    issues.push(`Item ${item.id} does not permit machine processing.`)
  }
  if (item && item.projectId !== policy.projectId) {
    issues.push('Item and research policy belong to different Projects.')
  }
  if (issues.length) throw new DomainInvariantError('External processing is not permitted.', issues)
}

export function provenanceForAgent(
  agent: AgentIdentity,
  executedAt = new Date(),
  inputAssetSha256?: string,
  parameters?: Record<string, unknown>,
): AgentProvenance {
  return {
    agentIdentityId: agent.id,
    model: agent.model,
    modelVersion: agent.modelVersion,
    providerOrRuntime: agent.providerOrRuntime,
    harness: agent.harness,
    executedAt: executedAt.toISOString(),
    ...(inputAssetSha256 ? { inputAssetSha256 } : {}),
    ...(parameters ? { parameters: structuredClone(parameters) } : {}),
    ...(agent.responsibleUserId ? { responsibleUserId: agent.responsibleUserId } : {}),
    responsiblePolicy: agent.responsiblePolicy,
  }
}
