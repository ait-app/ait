import { z } from "zod";

// A catalog association for display only. It grants no permissions.
const PluginId = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const Scope = z.object({
  mode: z.enum(["all", "only", "manual"]),
  // In "all" mode these are exclusions.
  projectIds: z.array(z.string()),
});
const StrictScope = Scope.strict();
const Config = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("stdio"),
      command: z.string(),
      args: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("http"),
      url: z.string(),
      headers: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
]);

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("scan") }).strict(),
  z
    .object({ action: z.literal("import"), keys: z.array(z.string()).min(1), scope: StrictScope })
    .strict(),
  z
    .object({
      action: z.literal("save"),
      id: z.string().optional(),
      pluginId: PluginId.optional(),
      name: z.string(),
      scope: StrictScope,
      config: Config.optional(),
    })
    .strict()
    .refine(({ id, config, pluginId }) =>
      id === undefined ? config !== undefined : pluginId === undefined || config !== undefined,
    ),
  z.object({ action: z.literal("remove"), id: z.string() }).strict(),
  z.object({ action: z.literal("test"), id: z.string() }).strict(),
]);

// Responses strip unknown keys: a newer daemon may add fields, and none may reach a client cache.
// Deliberately distinct from the write-only transport. Paths and arguments may contain tokens.
const Summary = z.object({
  name: z.string(),
  type: z.enum(["stdio", "http"]),
  endpoint: z.string(),
  secretKeys: z.array(z.string()),
  providers: z.array(z.string()),
});
const Server = Summary.extend({
  id: z.string(),
  pluginId: PluginId.optional(),
  source: z.string().optional(),
  scope: Scope,
});
const Candidate = Summary.extend({
  key: z.string(),
  source: z.string(),
  conflict: z.boolean(),
});
const Result = z.object({
  servers: z.array(Server),
  candidates: z.array(Candidate).optional(),
  issues: z.array(z.string()).optional(),
  toolCount: z.number().int().nonnegative().optional(),
  testError: z.string().optional(),
});

export type ManagedMcpConfig = z.infer<typeof Config>;
export type ManagedMcpScope = z.infer<typeof Scope>;
export type ManagedMcpServer = z.infer<typeof Server>;
export type ManagedMcpCandidate = z.infer<typeof Candidate>;
export type ManagedMcpAction = z.infer<typeof Action>;
export type ManagedMcpResult = z.infer<typeof Result>;

export const ManagedMcpRequestSchema = z
  .object({
    type: z.literal("agent.mcp.manage.request"),
    requestId: z.string(),
    operation: Action,
  })
  .strict();
export const ManagedMcpResponseSchema = z.object({
  type: z.literal("agent.mcp.manage.response"),
  payload: Result.extend({ requestId: z.string() }),
});
