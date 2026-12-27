import { createInterface } from 'readline';
import { analyzeSnapshot, buildHealthReport, paginateFindings, sortFindings, type Severity } from './findings';
import { runDeepScan } from './deepScan';
import { collectRepoSnapshot } from './snapshotCollector';

const SERVER_INFO = {
  name: 'git-network-live',
  version: '1.3.0',
};

const PROTOCOL_VERSION = '2024-11-05';

export const MCP_TOOLS = [
  {
    name: 'health',
    description:
      'Summarize repository health (counts, scope, top findings, skipped rules). Read-only, token-efficient JSON.',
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
      'List structured, sanitized Git findings (clock-skew, empty-commit, noop-merge, identity-split, behind-stale, upstream-gone). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        min_severity: { type: 'string', enum: ['info', 'warn', 'error'] },
        rule: { type: 'string', description: 'Filter by rule ID' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'explain',
    description: 'Return full evidence, benign explanations, and safe fix guidance for a single finding ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Deterministic finding ID (e.g. f-8c21a0)' },
        repo: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        limit: { type: 'integer', minimum: 1, maximum: 10000 },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function asSeverity(value: unknown): Severity | undefined {
  return value === 'info' || value === 'warn' || value === 'error' ? value : undefined;
}

function asLimit(value: unknown, fallback: number, max = 10_000): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.min(max, Math.trunc(value));
  }
  return fallback;
}

export async function handleMcpRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  // Notifications have no id and expect no response.
  if (req.id === undefined || req.method.startsWith('notifications/')) {
    return null;
  }

  const id = req.id;

  switch (req.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'tools/call': {
      const name = typeof req.params?.name === 'string' ? req.params.name : '';
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      const repo = typeof args.repo === 'string' && args.repo.trim() ? args.repo.trim() : '.';

      try {
        if (name === 'health') {
          const snapshot = await collectRepoSnapshot(repo, { limit: asLimit(args.limit, 2000) });
          const base = analyzeSnapshot(snapshot);
          const deep =
            args.deep === true
              ? await runDeepScan(snapshot, { includeConflictForecast: true })
              : { findings: [], skipped: [{ rule: 'conflict-forecast', why: 'opt_in' }] };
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
          const snapshot = await collectRepoSnapshot(repo, { limit: 2000 });
          const { findings } = analyzeSnapshot(snapshot);
          const page = paginateFindings(findings, {
            minSeverity: asSeverity(args.min_severity),
            rule: typeof args.rule === 'string' ? args.rule : undefined,
            limit: asLimit(args.limit, 20, 100),
            cursor: typeof args.cursor === 'string' ? args.cursor : undefined,
          });
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(page) }] },
          };
        }

        if (name === 'explain') {
          const findingId = typeof args.id === 'string' ? args.id.trim() : '';
          if (!findingId) {
            return {
              jsonrpc: '2.0',
              id,
              result: { isError: true, content: [{ type: 'text', text: 'Missing required argument: id' }] },
            };
          }
          const snapshot = await collectRepoSnapshot(repo, { limit: asLimit(args.limit, 2000) });
          const { findings } = analyzeSnapshot(snapshot);
          const match = findings.find((f) => f.id === findingId);
          if (!match) {
            return {
              jsonrpc: '2.0',
              id,
              result: { isError: true, content: [{ type: 'text', text: `Finding not found: ${findingId}` }] },
            };
          }
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify({ v: 1, item: match }) }] },
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown tool: ${name}` },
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

/* c8 ignore next 26 */
export function startMcpStdioServer(): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }
    handleMcpRequest(parsed).then(
      (res) => {
        if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
      },
      (err) => {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id ?? null,
            error: { code: -32603, message: String(err) },
          })}\n`,
        );
      },
    );
  });
}

/* c8 ignore next 3 */
if (typeof require !== 'undefined' && require.main === module) {
  startMcpStdioServer();
}
