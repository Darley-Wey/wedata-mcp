import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildInspectorLaunchSpec } from "./inspect.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_EXPECTED_TOOL_COUNT = 14;
const CHECK_TIMEOUT_MS = 60_000;

interface InspectorFinding {
  rule?: string;
  severity?: string;
  schema?: string;
  path?: string;
  issue?: string;
}

interface InspectorToolFindings {
  toolName?: string;
  findings?: InspectorFinding[];
}

interface InspectorToolsListEnvelope {
  result?: {
    tools?: unknown[];
  };
  schemaFindings?: InspectorToolFindings[];
}

export interface InspectorCheckOptions {
  expectedToolCount?: number;
  distEntry?: string;
}

export interface InspectorCheckSummary {
  toolCount: number;
  errorCount: number;
  warningCount: number;
}

export function runInspectorZeroWarningCheck(
  options: InspectorCheckOptions = {},
): InspectorCheckSummary {
  const expectedToolCount =
    options.expectedToolCount ?? DEFAULT_EXPECTED_TOOL_COUNT;
  const distEntry = options.distEntry ?? path.join(root, "dist", "index.js");

  if (!fs.existsSync(distEntry)) {
    throw new Error(
      `DIST_NOT_BUILT: ${distEntry} does not exist. Run "npm run build" first.`,
    );
  }

  const inspectorArgs = [
    "--cli",
    "--strict",
    "--format",
    "json",
    "--method",
    "tools/list",
    "--",
    process.execPath,
    distEntry,
  ];

  const launch = buildInspectorLaunchSpec(inspectorArgs);
  const proc = spawnSync(launch.command, launch.args, {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: CHECK_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
    shell: false,
  });

  if (proc.error) {
    throw new Error(`INSPECTOR_SPAWN_ERROR: ${proc.error.message}`);
  }

  const stderr = (proc.stderr ?? "").trim();
  const stdout = (proc.stdout ?? "").trim();

  if (proc.status !== 0) {
    throw new Error(
      `INSPECTOR_EXIT_${proc.status ?? "SIGNAL"}${stderr ? `\n${stderr}` : ""}`,
    );
  }

  let parsed: InspectorToolsListEnvelope;
  try {
    parsed = JSON.parse(stdout) as InspectorToolsListEnvelope;
  } catch {
    throw new Error("INSPECTOR_INVALID_JSON_OUTPUT");
  }

  const tools = parsed.result?.tools;
  if (!Array.isArray(tools) || tools.length !== expectedToolCount) {
    throw new Error(
      `INSPECTOR_UNEXPECTED_TOOL_COUNT: expected ${expectedToolCount}, got ${Array.isArray(tools) ? tools.length : "non-array"}`,
    );
  }

  const toolFindings = Array.isArray(parsed.schemaFindings)
    ? parsed.schemaFindings
    : [];
  const flattened = toolFindings.flatMap((entry) =>
    (entry.findings ?? []).map((finding) => ({
      toolName: entry.toolName ?? "unknown",
      severity: finding.severity ?? "warning",
      rule: finding.rule ?? "unknown",
      schema: finding.schema ?? "",
      path: finding.path ?? "",
      issue: finding.issue ?? "",
    })),
  );

  if (flattened.length > 0) {
    const details = flattened
      .map(
        (item) =>
          `  - [${item.severity}] ${item.toolName} (${item.schema}.${item.path}) [${item.rule}]: ${item.issue}`,
      )
      .join("\n");
    throw new Error(
      `INSPECTOR_SCHEMA_FINDINGS (${flattened.length} finding(s)):\n${details}`,
    );
  }

  if (stderr.length > 0) {
    throw new Error(`INSPECTOR_NON_EMPTY_STDERR:\n${stderr}`);
  }

  return {
    toolCount: tools.length,
    errorCount: 0,
    warningCount: 0,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const summary = runInspectorZeroWarningCheck();
    console.log(
      `MCP Inspector zero-warning check: PASS (${summary.toolCount} tools, ${summary.errorCount} errors, ${summary.warningCount} warnings)`,
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "INSPECTOR_CHECK_FAILED";
    console.error(`MCP Inspector check failed: ${message}`);
    process.exitCode = 1;
  }
}
