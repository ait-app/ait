import { z } from "zod";

// Host-wide MCP servers installed in the agent CLIs on a machine. Provider ids are open strings.
// Response objects strip unknown keys: a newer daemon may add fields, and none may reach a client.

const McpTransportSchema = z.enum(["stdio", "http", "sse"]);
const McpServerTypeSchema = z.enum(["stdio", "http", "sse", "unknown"]);
const McpCellStateSchema = z.enum(["enabled", "disabled", "absent", "unsupported"]);

const McpProviderSchema = z.object({
  id: z.string(),
  status: z.enum(["ready", "missing", "unreadable"]),
  configPath: z.string(),
  transports: z.array(McpTransportSchema),
  supportsCwd: z.boolean(),
});

const McpCellSchema = z.object({ provider: z.string(), state: McpCellStateSchema });

const McpServerSchema = z.object({
  name: z.string(),
  type: McpServerTypeSchema,
  endpoint: z.string(),
  secretKeys: z.array(z.string()),
  differs: z.boolean(),
  cells: z.array(McpCellSchema),
});

const McpSnapshotSchema = z.object({
  providers: z.array(McpProviderSchema),
  servers: z.array(McpServerSchema),
});

// A null value keeps the value already stored under the save request's `source`.
const SecretValuesSchema = z.record(z.string(), z.string().nullable());

const stdioShape = {
  type: z.literal("stdio"),
  command: z.string(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  env: SecretValuesSchema.optional(),
};
const remoteShape = {
  url: z.string(),
  headers: SecretValuesSchema.optional(),
};

// The generated validator only accepts a literal discriminator, so http and sse are two members.
const McpRequestConfigSchema = z.discriminatedUnion("type", [
  z.object(stdioShape).strict(),
  z.object({ type: z.literal("http"), ...remoteShape }).strict(),
  z.object({ type: z.literal("sse"), ...remoteShape }).strict(),
]);
const McpResponseConfigSchema = z.discriminatedUnion("type", [
  z.object(stdioShape),
  z.object({ type: z.literal("http"), ...remoteShape }),
  z.object({ type: z.literal("sse"), ...remoteShape }),
]);

export type McpTransport = z.infer<typeof McpTransportSchema>;
export type McpServerType = z.infer<typeof McpServerTypeSchema>;
export type McpCellState = z.infer<typeof McpCellStateSchema>;
export type McpProvider = z.infer<typeof McpProviderSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type McpSnapshot = z.infer<typeof McpSnapshotSchema>;
export type McpServerConfig = z.infer<typeof McpRequestConfigSchema>;

export const AgentMcpListRequestSchema = z
  .object({ type: z.literal("agent.mcp.list.request"), requestId: z.string() })
  .strict();
export const AgentMcpGetRequestSchema = z
  .object({
    type: z.literal("agent.mcp.get.request"),
    requestId: z.string(),
    name: z.string(),
    provider: z.string().optional(),
  })
  .strict();
export const AgentMcpSetEnabledRequestSchema = z
  .object({
    type: z.literal("agent.mcp.set_enabled.request"),
    requestId: z.string(),
    name: z.string(),
    provider: z.string(),
    enabled: z.boolean(),
  })
  .strict();
export const AgentMcpSaveRequestSchema = z
  .object({
    type: z.literal("agent.mcp.save.request"),
    requestId: z.string(),
    name: z.string(),
    mode: z.enum(["create", "update"]),
    source: z.string().optional(),
    config: McpRequestConfigSchema,
    providers: z.array(z.string()),
  })
  .strict();
export const AgentMcpRemoveRequestSchema = z
  .object({
    type: z.literal("agent.mcp.remove.request"),
    requestId: z.string(),
    name: z.string(),
  })
  .strict();

function snapshotResponse<const Type extends string>(type: Type) {
  return z.object({
    type: z.literal(type),
    payload: McpSnapshotSchema.extend({ requestId: z.string() }),
  });
}

export const AgentMcpListResponseSchema = snapshotResponse("agent.mcp.list.response");
export const AgentMcpSetEnabledResponseSchema = snapshotResponse("agent.mcp.set_enabled.response");
export const AgentMcpSaveResponseSchema = snapshotResponse("agent.mcp.save.response");
export const AgentMcpRemoveResponseSchema = snapshotResponse("agent.mcp.remove.response");
export const AgentMcpGetResponseSchema = z.object({
  type: z.literal("agent.mcp.get.response"),
  payload: z.object({
    requestId: z.string(),
    name: z.string(),
    provider: z.string(),
    config: McpResponseConfigSchema,
  }),
});

/** MCP responses by type, for the validator to re-parse and so strip unknown keys. */
export const AGENT_MCP_RESPONSE_SCHEMAS: ReadonlyMap<string, z.ZodType> = new Map<
  string,
  z.ZodType
>(
  [
    AgentMcpListResponseSchema,
    AgentMcpGetResponseSchema,
    AgentMcpSetEnabledResponseSchema,
    AgentMcpSaveResponseSchema,
    AgentMcpRemoveResponseSchema,
  ].map((schema) => [schema.shape.type.value, schema]),
);
