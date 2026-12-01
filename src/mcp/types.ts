import type {
  CallToolResult,
  McpServer,
  StandardSchemaWithJSON,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { toPublicErrorPayload } from "../core/errors.js";
import type { WeDataRuntimeLike } from "../runtime.js";

export interface ToolModule {
  readonly name: string;
  register(server: McpServer, runtime: WeDataRuntimeLike): void;
}

export interface JsonToolDefinition<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny,
> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: TInput;
  readonly outputSchema: TOutput;
  readonly annotations: ToolAnnotations;
  handler(
    input: z.infer<TInput>,
    runtime: WeDataRuntimeLike,
  ): Promise<z.infer<TOutput>> | z.infer<TOutput>;
}

export interface CustomToolDefinition<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny,
> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: TInput;
  readonly outputSchema: TOutput;
  readonly annotations: ToolAnnotations;
  handler(
    input: z.infer<TInput>,
    runtime: WeDataRuntimeLike,
  ): Promise<CallToolResult> | CallToolResult;
}

function registerQueuedTool<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny,
>(
  server: McpServer,
  runtime: WeDataRuntimeLike,
  def: {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly inputSchema: TInput;
    readonly outputSchema: TOutput;
    readonly annotations: ToolAnnotations;
  },
  execute: (input: z.infer<TInput>) => Promise<CallToolResult>,
): void {
  server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema: def.inputSchema as unknown as StandardSchemaWithJSON,
      outputSchema: def.outputSchema as unknown as StandardSchemaWithJSON,
      annotations: def.annotations,
    },
    async (args) => {
      try {
        return await runtime.queue.run(() =>
          execute(args as z.infer<TInput>),
        );
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(toPublicErrorPayload(error)),
            },
          ],
        };
      }
    },
  );
}

export function registerJsonTool<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny,
>(
  server: McpServer,
  runtime: WeDataRuntimeLike,
  def: JsonToolDefinition<TInput, TOutput>,
): void {
  registerQueuedTool(server, runtime, def, async (input) => {
    const result = await def.handler(input, runtime);
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result as Record<string, unknown>,
    };
  });
}

export function registerCustomTool<
  TInput extends z.ZodTypeAny,
  TOutput extends z.ZodTypeAny,
>(
  server: McpServer,
  runtime: WeDataRuntimeLike,
  def: CustomToolDefinition<TInput, TOutput>,
): void {
  registerQueuedTool(server, runtime, def, async (input) =>
    def.handler(input, runtime),
  );
}
