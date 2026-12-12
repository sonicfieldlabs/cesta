import appPackage from '../package.json' with { type: 'json' }
import { Ajv } from 'ajv'
import { isStableId } from '@cesta/domain'
import type { ResearchCapability } from '@cesta/domain'

export const CESTA_MCP_PROTOCOL_VERSION = '2026-07-28' as const

export interface CestaToolDefinition {
  name: `cesta.${ResearchCapability}`
  title: string
  description: string
  inputSchema: Record<string, unknown>
}

const toolDefinitions: Record<ResearchCapability, CestaToolDefinition> = {
  get_item: {
    name: 'cesta.get_item',
    title: 'Get a Cesta Item',
    description: 'Read one permission-filtered Item without exposing unavailable private fields.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['itemId'],
      properties: { itemId: { type: 'string' } },
    },
  },
  search_items: {
    name: 'cesta.search_items',
    title: 'Search Cesta Items',
    description: 'Search one Project through the same permission and privacy boundary as the API.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: { type: 'string' },
        text: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
  },
  create_listening_record: {
    name: 'cesta.create_listening_record',
    title: 'Create an attributed listening record',
    description:
      'Append an agent-attributed listening record only when Project, Agent, Item, and user permissions allow it.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['itemId', 'agentId', 'expectedRevision', 'body', 'epistemicSummary'],
      properties: {
        itemId: { type: 'string' },
        agentId: { type: 'string' },
        expectedRevision: { type: 'integer', minimum: 1 },
        body: { type: 'string', minLength: 1 },
        epistemicSummary: {
          type: 'array',
          uniqueItems: true,
          items: { enum: ['heard', 'measured', 'inferred', 'undetermined', 'context', 'response'] },
        },
        targetAssetId: { type: 'string' },
        startMs: { type: 'integer', minimum: 0 },
        endMs: { type: 'integer', minimum: 0 },
        parameters: { type: 'object' },
      },
    },
  },
  attach_annotation: {
    name: 'cesta.attach_annotation',
    title: 'Attach an attributed annotation',
    description:
      'Append an annotation to an Agent-owned listening record under external-processing policy.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'itemId',
        'recordId',
        'agentId',
        'expectedRevision',
        'targetAssetId',
        'startMs',
        'body',
        'epistemicStatus',
      ],
      properties: {
        itemId: { type: 'string' },
        recordId: { type: 'string' },
        agentId: { type: 'string' },
        expectedRevision: { type: 'integer', minimum: 1 },
        targetAssetId: { type: 'string' },
        startMs: { type: 'integer', minimum: 0 },
        endMs: { type: 'integer', minimum: 0 },
        body: { type: 'string', minLength: 1 },
        epistemicStatus: {
          enum: ['heard', 'measured', 'inferred', 'undetermined', 'context', 'response'],
        },
        tags: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  list_project_vocabularies: {
    name: 'cesta.list_project_vocabularies',
    title: 'List Project vocabularies',
    description: 'Read controlled Project vocabulary values and labels.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: { projectId: { type: 'string' } },
    },
  },
  export_record: {
    name: 'cesta.export_record',
    title: 'Export a listening record',
    description: 'Export one authorized listening record as a Cesta or Akousma envelope.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['itemId', 'recordId', 'format'],
      properties: {
        itemId: { type: 'string' },
        recordId: { type: 'string' },
        format: { enum: ['cesta', 'akousma'] },
      },
    },
  },
}

const validator = new Ajv({ ownProperties: true })
const tools = new Map(
  Object.entries(toolDefinitions).map(([name, tool]) => [
    name,
    validator.compile(tool.inputSchema),
  ]),
)

export function cestaMcpTools(capabilities: ResearchCapability[]): CestaToolDefinition[] {
  return [...new Set(capabilities)]
    .filter((name) => tools.has(name))
    .map((capability) => structuredClone(toolDefinitions[capability]))
}

export interface McpRequest {
  jsonrpc: '2.0'
  id?: string | number
  method: 'server/discover' | 'tools/list' | 'tools/call'
  params?: Record<string, unknown>
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

export interface CestaMcpHost<TContext> {
  capabilities(context: TContext, signal?: AbortSignal): Promise<ResearchCapability[]>
  call(
    context: TContext,
    capability: ResearchCapability,
    argumentsValue: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
}

function response(id: McpRequest['id'], result: unknown) {
  return { jsonrpc: '2.0' as const, id: id ?? null, result }
}

function error(id: McpRequest['id'], code: number, message: string, data?: unknown) {
  return {
    jsonrpc: '2.0' as const,
    id: id ?? null,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  }
}

export class CestaMcpPrototype<TContext> {
  constructor(private readonly host: CestaMcpHost<TContext>) {}

  async handle(request: McpRequest, context: TContext, parent?: AbortSignal) {
    if (
      !object(request) ||
      request.jsonrpc !== '2.0' ||
      (request.id !== undefined &&
        typeof request.id !== 'string' &&
        !Number.isFinite(request.id)) ||
      (request.params !== undefined && !object(request.params))
    )
      return error(undefined, -32600, 'Invalid JSON-RPC request.')
    const timeout = AbortSignal.timeout(30000)
    const signal = parent ? AbortSignal.any([timeout, parent]) : timeout
    const stopped = () => error(request.id, -32800, 'Request cancelled or timed out.')
    if (signal.aborted) return stopped()
    let cancel!: () => void
    const cancellation = new Promise<ReturnType<typeof stopped>>((resolve) => {
      cancel = () => resolve(stopped())
      signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      return await Promise.race([cancellation, this.dispatch(request, context, signal)])
    } catch {
      return error(request.id, -32603, 'Research host unavailable.')
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  private async dispatch(request: McpRequest, context: TContext, signal: AbortSignal) {
    if (
      request.params?.protocolVersion !== undefined &&
      request.params.protocolVersion !== CESTA_MCP_PROTOCOL_VERSION
    )
      return error(request.id, -32602, 'Incompatible protocol version.')
    if (request.method === 'server/discover') {
      return response(request.id, {
        protocolVersion: CESTA_MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'cesta-research', version: appPackage.version },
      })
    }
    const grants = await this.host.capabilities(context, signal)
    signal.throwIfAborted()
    const capabilities = Array.isArray(grants) ? grants : []
    if (request.method === 'tools/list') {
      return response(request.id, { tools: cestaMcpTools(capabilities) })
    }
    if (request.method !== 'tools/call') return error(request.id, -32601, 'Method not found.')
    const name = string(request.params?.name)
    const capability = name?.startsWith('cesta.') ? name.slice('cesta.'.length) : undefined
    if (
      !capability ||
      !tools.has(capability) ||
      !capabilities.includes(capability as ResearchCapability)
    ) {
      return error(request.id, -32602, `Unknown or unavailable tool: ${name ?? 'missing'}`)
    }
    const argumentsValue = object(request.params?.arguments)
    if (
      !argumentsValue ||
      !tools.get(capability)!(argumentsValue) ||
      Object.entries(argumentsValue).some(
        ([key, value]) => key.endsWith('Id') && !isStableId(value),
      ) ||
      (typeof argumentsValue.endMs === 'number' &&
        (typeof argumentsValue.startMs !== 'number' ||
          argumentsValue.endMs < argumentsValue.startMs))
    )
      return error(request.id, -32602, 'Invalid tool arguments.')
    try {
      const result = await this.host.call(
        context,
        capability as ResearchCapability,
        argumentsValue,
        signal,
      )
      return response(request.id, {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
        isError: false,
      } satisfies McpToolResult)
    } catch {
      return response(request.id, {
        content: [
          {
            type: 'text',
            text: 'The Cesta tool call failed.',
          },
        ],
        isError: true,
      } satisfies McpToolResult)
    }
  }
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}
