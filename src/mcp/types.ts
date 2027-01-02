import type {
  CallToolResult,
  McpServer,
  StandardSchemaWithJSON,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { toPublicErrorPayload } from "../core/errors.js";
import type { WeDataRuntimeLike } from "../runtime.js";

const SCHEMA_MAP_KEYWORDS = [
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
] as const;

const SCHEMA_ARRAY_KEYWORDS = [
  "prefixItems",
  "allOf",
  "anyOf",
  "oneOf",
] as const;

const SINGLE_SCHEMA_KEYWORDS = ["contains", "not", "if", "then", "else"] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isEmptyPlainObject(value: unknown): boolean {
  return isPlainRecord(value) && Object.keys(value).length === 0;
}

function normalizeSchemaRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    normalized[key] = isPlainRecord(value)
      ? normalizePortableJsonSchema(value)
      : value;
  }
  return normalized;
}

function normalizeSchemaList(items: readonly unknown[]): unknown[] {
  return items.map((entry) =>
    isPlainRecord(entry) ? normalizePortableJsonSchema(entry) : entry,
  );
}

/**
 * Normalizes Zod v4 JSON Schema output for maximum cross-client portability
 * (eliminating MCP Inspector schema-lint warnings while preserving semantics):
 * - Converts `additionalProperties: {}` (from `z.looseObject`) to `true`
 * - Unwraps single-element `type: ["..."]` arrays and splits multi-element `type: [...]` unions into `anyOf`
 */
export function normalizePortableJsonSchema(
  node: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...node };

  if (Array.isArray(out.type) && out.type.length > 0) {
    const types = out.type.filter(
      (item): item is string => typeof item === "string",
    );
    if (types.length === out.type.length) {
      if (types.length === 1) {
        out.type = types[0];
      } else {
        delete out.type;
        const branches = types.map((typeName) => ({ type: typeName }));
        if (Array.isArray(out.anyOf)) {
          const existingAllOf = Array.isArray(out.allOf) ? out.allOf : [];
          out.allOf = [...existingAllOf, { anyOf: branches }];
        } else {
          out.anyOf = branches;
        }
      }
    }
  }

  for (const key of SCHEMA_MAP_KEYWORDS) {
    const mapValue = out[key];
    if (isPlainRecord(mapValue)) {
      out[key] = normalizeSchemaRecord(mapValue);
    }
  }

  if (isPlainRecord(out.dependencies)) {
    out.dependencies = normalizeSchemaRecord(out.dependencies);
  }

  for (const key of SCHEMA_ARRAY_KEYWORDS) {
    const arrValue = out[key];
    if (Array.isArray(arrValue)) {
      out[key] = normalizeSchemaList(arrValue);
    }
  }

  if (isPlainRecord(out.items)) {
    out.items = normalizePortableJsonSchema(out.items);
  } else if (Array.isArray(out.items)) {
    out.items = normalizeSchemaList(out.items);
  }

  if (isEmptyPlainObject(out.additionalProperties)) {
    out.additionalProperties = true;
  } else if (isPlainRecord(out.additionalProperties)) {
    out.additionalProperties = normalizePortableJsonSchema(
      out.additionalProperties,
    );
  }

  for (const key of SINGLE_SCHEMA_KEYWORDS) {
    const sub = out[key];
    if (isPlainRecord(sub)) {
      out[key] = normalizePortableJsonSchema(sub);
    }
  }

  return out;
}

function toPortableStandardSchema(
  schema: z.ZodType,
): StandardSchemaWithJSON {
  const std = (schema as unknown as StandardSchemaWithJSON)["~standard"];
  return {
    "~standard": {
      version: std.version,
      vendor: std.vendor,
      validate: (value) => std.validate(value),
      jsonSchema: {
        input: (options) =>
          normalizePortableJsonSchema(std.jsonSchema.input(options)),
        output: (options) =>
          normalizePortableJsonSchema(std.jsonSchema.output(options)),
      },
    },
  };
}

export interface ToolModule {
  readonly name: string;
  register(server: McpServer, runtime: WeDataRuntimeLike): void;
}

export interface JsonToolDefinition<
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: TInput;
  readonly outputSchema: TOutput;
  readonly annotations: ToolAnnotations;
  readonly _meta?: Record<string, unknown>;
  handler(
    input: z.infer<TInput>,
    runtime: WeDataRuntimeLike,
  ): Promise<z.infer<TOutput>> | z.infer<TOutput>;
}

export interface CustomToolDefinition<
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: TInput;
  readonly outputSchema: TOutput;
  readonly annotations: ToolAnnotations;
  readonly _meta?: Record<string, unknown>;
  handler(
    input: z.infer<TInput>,
    runtime: WeDataRuntimeLike,
  ): Promise<CallToolResult> | CallToolResult;
}

function registerQueuedTool<
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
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
    readonly _meta?: Record<string, unknown>;
  },
  execute: (input: z.infer<TInput>) => Promise<CallToolResult>,
): void {
  server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema: toPortableStandardSchema(def.inputSchema),
      outputSchema: toPortableStandardSchema(def.outputSchema),
      annotations: def.annotations,
      ...(def._meta ? { _meta: def._meta } : {}),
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
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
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
  TInput extends z.ZodType,
  TOutput extends z.ZodType,
>(
  server: McpServer,
  runtime: WeDataRuntimeLike,
  def: CustomToolDefinition<TInput, TOutput>,
): void {
  registerQueuedTool(server, runtime, def, async (input) =>
    def.handler(input, runtime),
  );
}
