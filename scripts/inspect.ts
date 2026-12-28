import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export type InspectTarget = "dist" | "dev";

const root = fileURLToPath(new URL("../", import.meta.url));
export const INSPECTOR_PACKAGE = "@modelcontextprotocol/inspector";
const HELP_OR_VERSION_FLAGS = new Set(["-h", "--help", "-V", "--version"]);

export interface ResolveNpxCliOptions {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  existsSync?: (candidate: string) => boolean;
}

export function resolveNpxCliPath(
  options: ResolveNpxCliOptions = {},
): string | null {
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const existsSync = options.existsSync ?? fs.existsSync;

  const candidates: string[] = [];
  if (env.npm_execpath) {
    candidates.push(path.join(path.dirname(env.npm_execpath), "npx-cli.js"));
  }
  const nodeDir = path.dirname(execPath);
  candidates.push(
    path.join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
  );
  if (env.APPDATA) {
    candidates.push(
      path.join(env.APPDATA, "npm", "node_modules", "npm", "bin", "npx-cli.js"),
    );
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export interface InspectorLaunchSpec {
  command: string;
  args: string[];
}

export interface BuildInspectorLaunchOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  npxCliPath?: string | null;
}

export function buildInspectorLaunchSpec(
  inspectorArgs: readonly string[],
  options: BuildInspectorLaunchOptions = {},
): InspectorLaunchSpec {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const npxCliPath =
    options.npxCliPath !== undefined
      ? options.npxCliPath
      : resolveNpxCliPath({ execPath });

  if (npxCliPath) {
    return {
      command: execPath,
      args: [npxCliPath, "-y", INSPECTOR_PACKAGE, ...inspectorArgs],
    };
  }

  if (platform === "win32") {
    throw new Error(
      "Unable to locate npx-cli.js on Windows. Ensure Node.js/npm is installed cleanly (shell fallback is disabled for safe argument quoting).",
    );
  }

  return {
    command: "npx",
    args: ["-y", INSPECTOR_PACKAGE, ...inspectorArgs],
  };
}

function resolveTscBin(): string {
  const candidates = [
    path.join(root, "node_modules", "@typescript", "native", "bin", "tsc"),
    path.join(root, "node_modules", "typescript", "bin", "tsc"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error("Unable to locate local TypeScript compiler binary (tsc).");
  }
  return found;
}

function buildDist(): void {
  const tscBin = resolveTscBin();
  const result = spawnSync(process.execPath, [tscBin], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });

  if (result.error) {
    console.error(`Build failed: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.status ?? 1);
  }
}

function parseArgs(argv: readonly string[]): {
  target: InspectTarget;
  inspectorArgs: string[];
} {
  const [first, ...rest] = argv;
  if (first === "dist" || first === "dev") {
    return { target: first, inspectorArgs: rest };
  }
  return { target: "dist", inspectorArgs: [...argv] };
}

function isHelpOrVersionOnly(args: readonly string[]): boolean {
  const separatorIndex = args.indexOf("--");
  const optionSlice =
    separatorIndex === -1 ? args : args.slice(0, separatorIndex);
  return optionSlice.some((arg) => HELP_OR_VERSION_FLAGS.has(arg));
}

function buildTargetCommand(
  target: InspectTarget,
  options: { execPath?: string; rootDir?: string } = {},
): string[] {
  const execPath = options.execPath ?? process.execPath;
  const rootDir = options.rootDir ?? root;
  if (target === "dev") {
    return [execPath, "--import", "tsx", path.join(rootDir, "src", "index.ts")];
  }
  return [execPath, path.join(rootDir, "dist", "index.js")];
}

export interface PreparedInspectorArgs {
  helpOrVersion: boolean;
  finalArgs: string[];
}

export function prepareInspectorArgs(
  target: InspectTarget,
  inspectorArgs: readonly string[],
  options: { execPath?: string; rootDir?: string } = {},
): PreparedInspectorArgs {
  if (isHelpOrVersionOnly(inspectorArgs)) {
    return {
      helpOrVersion: true,
      finalArgs: [...inspectorArgs],
    };
  }

  let cleanedArgs = [...inspectorArgs];
  const separatorIndex = cleanedArgs.indexOf("--");
  if (separatorIndex !== -1) {
    if (separatorIndex < cleanedArgs.length - 1) {
      throw new Error(
        'Unexpected arguments after "--": scripts/inspect.ts manages the MCP server target command automatically.',
      );
    }
    cleanedArgs = cleanedArgs.slice(0, separatorIndex);
  }

  return {
    helpOrVersion: false,
    finalArgs: [...cleanedArgs, "--", ...buildTargetCommand(target, options)],
  };
}

function main(): void {
  const { target, inspectorArgs } = parseArgs(process.argv.slice(2));
  let prepared: PreparedInspectorArgs;
  let launch: InspectorLaunchSpec;
  try {
    prepared = prepareInspectorArgs(target, inspectorArgs);
    if (target === "dist" && !prepared.helpOrVersion) {
      buildDist();
    }
    launch = buildInspectorLaunchSpec(prepared.finalArgs);
  } catch (error) {
    console.error(
      `Failed to prepare MCP Inspector launch: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }

  const child = spawn(launch.command, launch.args, {
    cwd: root,
    stdio: "inherit",
    shell: false,
  });

  const forwardSignal = (signal: NodeJS.Signals): void => {
    if (!child.killed) {
      child.kill(signal);
    }
  };
  process.once("SIGINT", () => forwardSignal("SIGINT"));
  process.once("SIGTERM", () => forwardSignal("SIGTERM"));

  child.on("error", (error) => {
    console.error(`Failed to launch MCP Inspector: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main();
}
