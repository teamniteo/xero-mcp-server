import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";

import { isToolAllowed, ToolGroup } from "../helpers/write-mode.js";
import { ToolDefinition } from "../types/tool-definition.js";
import { CreateTools } from "./create/index.js";
import { DeleteTools } from "./delete/index.js";
import { GetTools } from "./get/index.js";
import { ListTools } from "./list/index.js";
import ApproveInvoiceTool from "./niteo/approve-invoice.tool.js";
import CreateAttachmentTool from "./niteo/create-attachment.tool.js";
import { GetBankStatementTool, GetBankSummaryTool, ListBankAccountsTool } from "./niteo/bank-tools.js";
import { UpdateTools } from "./update/index.js";

type Factory = () => ToolDefinition<ZodRawShapeCompat>;

export const TOOL_GROUPS: Array<[ToolGroup, Factory[]]> = [
  ["write", DeleteTools],
  ["read", GetTools],
  ["write", [...CreateTools, CreateAttachmentTool]],
  ["read", [...ListTools, ListBankAccountsTool, GetBankSummaryTool, GetBankStatementTool]],
  ["write", [...UpdateTools, ApproveInvoiceTool]],
];

// Names of the tools this server registers under the current write mode.
export function registeredToolNames(): string[] {
  return TOOL_GROUPS.flatMap(([group, tools]) =>
    tools.map((t) => t()).filter((t) => isToolAllowed(t.name, group)).map((t) => t.name),
  );
}

export function ToolFactory(server: McpServer) {
  for (const [group, tools] of TOOL_GROUPS) {
    for (const tool of tools.map((t) => t())) {
      if (!isToolAllowed(tool.name, group)) continue;
      server.tool(tool.name, tool.description, tool.schema, tool.handler);
    }
  }
}
