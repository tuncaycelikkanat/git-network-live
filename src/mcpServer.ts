import { readFileSync, realpathSync } from 'fs';
import { dirname, isAbsolute, relative, resolve } from 'path';
import { createInterface } from 'readline';
import {
  analyzeSnapshot,
  buildHealthReport,
  paginateFindings,
  sortFindings,
  VALID_RULE_IDS,
  type RuleId,
  type Severity,
} from './findings';
import { runDeepScan } from './deepScan';
import { collectRepoSnapshot } from './snapshotCollector';

declare const __APP_VERSION__: string | undefined;

export function getPackageVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__) {
    return __APP_VERSION__;
  }
  try {
    const pkgPath = resolve(__dirname, '..', 'package.json');
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version) return parsed.version;
  } catch {
    // Fallback below
  }
  return '1.6.0';
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const VALID_RULE_SET = new Set<string>(VALID_RULE_IDS);
const VALID_SEVERITIES = new Set<Severity>(['info', 'warn', 'error']);
const MAX_CONCURRENT_REQUESTS = 4;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const MCP_TOOLS = [
  {
    name: 'health',
    description:
      'Summarize repository health (counts, scope, profile, top findings, skipped rules). Read-only, token-efficient JSON.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        limit: { type: 'integer', minimum: 1, maximum: 10000, description: 'Max commits to scan (default 2000)' },
        deep: { type: 'boolean', description: 'Include tree scan and merge-tree conflict forecast (opt-in)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'findings',
    description:
      'List structured, sanitized Git findings across all built-in rules (set deep=true to include tree scan and conflict forecast). Read-only.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        min_severity: { type: 'string', enum: ['info', 'warn', 'error'] },
        rule: { type: 'string', enum: [...VALID_RULE_IDS], description: 'Filter by rule ID' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Page size (default 20)' },
        scan_limit: { type: 'integer', minimum: 1, maximum: 10000, description: 'Max commits to scan (default 2000)' },
        cursor: { type: 'string', description: 'Pagination cursor from previous response' },
        deep: { type: 'boolean', description: 'Include tree scan and merge-tree conflict forecast (opt-in)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'explain',
    description: 'Return full evidence, benign explanations, and safe fix guidance for a single finding ID. Read-only.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Deterministic finding ID (e.g. f-8c21a0b1c2d3)' },
        repo: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        limit: { type: 'integer', minimum: 1, maximum: 10000, description: 'Max commits to scan (default 2000)' },
        deep: { type: 'boolean', description: 'Search deep scan findings as well (opt-in)' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface McpServerOptions {
  /**
   * Optional list of allowed root directories. When set (non-empty), `repo` arguments
   * must resolve inside one of these directories. Pass `['*']` to explicitly allow any path.
   */
  allowRoots?: string[];
}

function asLimit(value: unknown, fallback: number, max = 10_000): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.min(max, Math.trunc(value));
  }
  return fallback;
}

function isSubpath(parentDir: string, candidatePath: string): boolean {
  const rel = relative(parentDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveAllowedRepo(rawRepo: string, allowRoots?: string[]): { repoPath: string; ceilingDir?: string } {
  if (rawRepo.includes('\0')) {
    throw new Error('Invalid repository path');
  }
  const resolved = resolve(rawRepo);
  let realRepo: string;
  try {
    realRepo = realpathSync(resolved);
  } catch {
    throw new Error(`Repository path does not exist: ${rawRepo}`);
  }

  if (!allowRoots || allowRoots.length === 0 || allowRoots.includes('*')) {
    return { repoPath: realRepo };
  }

  for (const root of allowRoots) {
    let realRoot: string;
    try {
      realRoot = realpathSync(resolve(root));
    } catch {
      continue;
    }
    if (isSubpath(realRoot, realRepo)) {
      // Ceiling is parent of realRoot so git stops at realRoot itself and never climbs above it.
      return { repoPath: realRepo, ceilingDir: dirname(realRoot) };
    }
  }

  throw new Error('Repository path is outside allowed roots (pass --allow-root to permit this directory)');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function handleMcpRequest(req: unknown, options: McpServerOptions = {}): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(req) || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const rawId = req.id;
  // Notifications have no id and expect no response.
  if (rawId === undefined || req.method.startsWith('notifications/')) {
    return null;
  }

  const id: string | number | null =
    typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;

  const params = isPlainObject(req.params) ? req.params : {};

  switch (req.method) {
    case 'initialize': {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'git-network-live',
            version: getPackageVersion(),
          },
        },
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : '';
      const args = isPlainObject(params.arguments) ? params.arguments : {};
      const rawRepo = typeof args.repo === 'string' && args.repo.trim() ? args.repo.trim() : '.';

      try {
        if (name !== 'health' && name !== 'findings' && name !== 'explain') {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unknown tool: ${name}` },
          };
        }

        const { repoPath, ceilingDir } = resolveAllowedRepo(rawRepo, options.allowRoots);
        const includeDeep = args.deep === true;

        if (name === 'health') {
          const snapshot = await collectRepoSnapshot(repoPath, {
            limit: asLimit(args.limit, 2000),
            ceilingDir,
          });
          const base = analyzeSnapshot(snapshot);
          const deep = includeDeep
            ? await runDeepScan(snapshot, { includeConflictForecast: true })
            : {
                findings: [],
                skipped: [
                  { rule: 'tree-scan', why: 'opt_in' },
                  { rule: 'conflict-forecast', why: 'opt_in' },
                ],
              };
          const report = buildHealthReport(snapshot, sortFindings([...base.findings, ...deep.findings]), [
            ...base.skipped,
            ...deep.skipped,
          ]);
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(report) }] },
          };
        }

        if (name === 'findings') {
          let minSeverity: Severity | undefined;
          if (args.min_severity !== undefined) {
            if (typeof args.min_severity !== 'string' || !VALID_SEVERITIES.has(args.min_severity as Severity)) {
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'Invalid min_severity (expected info, warn, or error)' }],
                },
              };
            }
            minSeverity = args.min_severity as Severity;
          }

          let rule: RuleId | undefined;
          if (args.rule !== undefined) {
            if (typeof args.rule !== 'string' || !VALID_RULE_SET.has(args.rule)) {
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: `Unknown rule: ${String(args.rule)}` }],
                },
              };
            }
            rule = args.rule as RuleId;
          }

          let cursor: string | undefined;
          if (args.cursor !== undefined) {
            if (typeof args.cursor !== 'string' || !/^\d+$/.test(args.cursor)) {
              return {
                jsonrpc: '2.0',
                id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'Invalid cursor (expected non-negative integer string)' }],
                },
              };
            }
            cursor = args.cursor;
          }

          const snapshot = await collectRepoSnapshot(repoPath, {
            limit: asLimit(args.scan_limit, 2000),
            ceilingDir,
          });
          const base = analyzeSnapshot(snapshot);
          const allFindings = includeDeep
            ? sortFindings([
                ...base.findings,
                ...(await runDeepScan(snapshot, { includeConflictForecast: true })).findings,
              ])
            : base.findings;
          const page = paginateFindings(allFindings, {
            minSeverity,
            rule,
            limit: asLimit(args.limit, 20, 100),
            cursor,
          });
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(page) }] },
          };
        }

        // explain
        const findingId = typeof args.id === 'string' ? args.id.trim() : '';
        if (!findingId || findingId.includes('\0')) {
          return {
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: 'Missing required argument: id' }] },
          };
        }
        const snapshot = await collectRepoSnapshot(repoPath, {
          limit: asLimit(args.limit, 2000),
          ceilingDir,
        });
        const base = analyzeSnapshot(snapshot);
        const allFindings = includeDeep
          ? sortFindings([
              ...base.findings,
              ...(await runDeepScan(snapshot, { includeConflictForecast: true })).findings,
            ])
          : base.findings;
        const match = allFindings.find((f) => f.id === findingId);
        if (!match) {
          const hint = includeDeep ? '' : ' (if this is a deep-scan finding, pass deep: true)';
          return {
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: `Finding not found: ${findingId}${hint}` }] },
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify({ v: 1, item: match }) }] },
        };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
          },
        };
      }
    }
    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      };
  }
}

export function parseAllowRootArgs(argv: string[]): string[] {
  const roots: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-root' && argv[i + 1]) {
      roots.push(argv[++i]);
    } else if (arg.startsWith('--allow-root=')) {
      const val = arg.slice('--allow-root='.length);
      if (val) roots.push(val);
    }
  }
  return roots.length > 0 ? roots : [process.cwd()];
}

/* c8 ignore next 65 */
export function startMcpStdioServer(
  options: McpServerOptions = { allowRoots: [process.cwd()] },
  streams: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {},
): Promise<void> {
  const input = streams.input ?? process.stdin;
  const output = streams.output ?? process.stdout;
  const rl = createInterface({ input, crlfDelay: Infinity });

  let active = 0;
  const queue: Array<() => void> = [];
  const inFlight = new Set<Promise<void>>();

  const runLimited = (task: () => Promise<void>): void => {
    const start = () => {
      active += 1;
      const promise = task().finally(() => {
        active -= 1;
        inFlight.delete(promise);
        const next = queue.shift();
        if (next) next();
      });
      inFlight.add(promise);
    };
    if (active < MAX_CONCURRENT_REQUESTS) start();
    else queue.push(start);
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      output.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }

    runLimited(async () => {
      try {
        if (Array.isArray(parsed)) {
          if (parsed.length === 0) {
            output.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })}\n`,
            );
            return;
          }
          const responses: JsonRpcResponse[] = [];
          for (const item of parsed) {
            const res = await handleMcpRequest(item, options);
            if (res) responses.push(res);
          }
          if (responses.length > 0) output.write(`${JSON.stringify(responses)}\n`);
          return;
        }
        const res = await handleMcpRequest(parsed, options);
        if (res) output.write(`${JSON.stringify(res)}\n`);
      } catch (err) {
        const safeId =
          isPlainObject(parsed) && (typeof parsed.id === 'string' || typeof parsed.id === 'number') ? parsed.id : null;
        output.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: safeId,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          })}\n`,
        );
      }
    });
  });

  return new Promise<void>((resolveDone) => {
    rl.on('close', () => {
      const drain = () => {
        if (inFlight.size === 0 && queue.length === 0) {
          resolveDone();
          return;
        }
        void Promise.allSettled([...inFlight]).then(drain);
      };
      drain();
    });
  });
}
