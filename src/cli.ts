import { parseArgs } from 'util';
import {
  analyzeSnapshot,
  buildHealthReport,
  meetsSeverity,
  paginateFindings,
  sortFindings,
  type Severity,
} from './findings';
import { runDeepScan } from './deepScan';
import { collectRepoSnapshot } from './snapshotCollector';
import { startMcpStdioServer } from './mcp';

const VALID_SEVERITIES = new Set<Severity>(['info', 'warn', 'error']);

function parseSeverity(value: string | undefined, flag: string): Severity | undefined {
  if (!value) return undefined;
  if (!VALID_SEVERITIES.has(value as Severity)) {
    throw new Error(`Invalid ${flag}: "${value}" (expected info, warn, or error)`);
  }
  return value as Severity;
}

function parseIntFlag(value: string | undefined, flag: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid ${flag}: "${value}" (expected positive integer)`);
  }
  return n;
}

const HELP_TEXT = `Usage:
  git-network-live health   [--repo .] [--limit 2000] [--deep] [--json] [--fail-on warn|error]
  git-network-live findings [--repo .] [--limit 20] [--deep] [--min-severity info|warn|error] [--rule id] [--cursor c] [--json] [--fail-on warn|error]
  git-network-live explain  <finding-id> [--repo .] [--limit 2000] [--json]
  git-network-live mcp      Start read-only MCP server over stdio

Exit codes:
  0  OK (no findings above --fail-on threshold)
  1  Findings meet or exceed --fail-on threshold
  2  Error or invalid usage`;

export async function runCli(
  argv: string[],
  io: { out: (s: string) => void; err: (s: string) => void } = {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
  },
): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        repo: { type: 'string', default: '.' },
        json: { type: 'boolean', default: false },
        deep: { type: 'boolean', default: false },
        limit: { type: 'string' },
        'min-severity': { type: 'string' },
        rule: { type: 'string' },
        cursor: { type: 'string' },
        'fail-on': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    io.err((error as Error).message);
    io.err(HELP_TEXT);
    return 2;
  }

  const values = parsed.values as {
    repo: string;
    json: boolean;
    deep: boolean;
    limit?: string;
    'min-severity'?: string;
    rule?: string;
    cursor?: string;
    'fail-on'?: string;
    help: boolean;
  };

  if (values.help || parsed.positionals.length === 0) {
    io.out(HELP_TEXT);
    return values.help ? 0 : 2;
  }

  const [command, arg1] = parsed.positionals;
  if (command === 'mcp') {
    startMcpStdioServer();
    return 0;
  }
  if (command !== 'health' && command !== 'findings' && command !== 'explain') {
    io.err(`Unknown command: "${command}"`);
    io.err(HELP_TEXT);
    return 2;
  }

  try {
    const failOn = parseSeverity(values['fail-on'], '--fail-on');
    const minSeverity = parseSeverity(values['min-severity'], '--min-severity');

    if (command === 'explain' && !arg1) {
      io.err('Missing <finding-id> argument for explain');
      return 2;
    }

    const scanLimit = command === 'findings' ? 2000 : parseIntFlag(values.limit, '--limit', 2000);
    const snapshot = await collectRepoSnapshot(values.repo, { limit: scanLimit });
    const base = analyzeSnapshot(snapshot);
    let findings = base.findings;
    let skipped = base.skipped;
    if (values.deep) {
      const deep = await runDeepScan(snapshot, { includeConflictForecast: true });
      findings = sortFindings([...findings, ...deep.findings]);
      skipped = [...skipped, ...deep.skipped];
    } else {
      skipped = [...skipped, { rule: 'conflict-forecast', why: 'opt_in' }];
    }

    if (command === 'health') {
      const report = buildHealthReport(snapshot, findings, skipped);
      if (values.json) {
        io.out(JSON.stringify(report));
      } else {
        io.out(
          `refs=${report.scope.refs} commits=${report.scope.commits}/${report.scope.total} shallow=${report.scope.shallow} errors=${report.counts.error} warns=${report.counts.warn} infos=${report.counts.info}`,
        );
      }
      return failOn && meetsSeverity(findings, failOn) ? 1 : 0;
    }

    if (command === 'findings') {
      const pageLimit = parseIntFlag(values.limit, '--limit', 20);
      const page = paginateFindings(findings, {
        minSeverity,
        rule: values.rule,
        limit: pageLimit,
        cursor: values.cursor,
      });
      if (values.json) {
        io.out(JSON.stringify(page));
      } else if (page.items.length === 0) {
        io.out('No findings.');
      } else {
        for (const f of page.items) {
          io.out(`[${f.sev}] ${f.id} ${f.rule} (${f.conf}): ${f.summary}`);
        }
      }
      return failOn && meetsSeverity(page.items, failOn) ? 1 : 0;
    }

    // explain
    const match = findings.find((f) => f.id === arg1);
    if (!match) {
      io.err(`Finding not found: ${arg1}`);
      return 2;
    }
    if (values.json) {
      io.out(JSON.stringify({ v: 1, item: match }));
    } else {
      io.out(`${match.id} [${match.sev}/${match.conf}] ${match.rule}`);
      io.out(`  ${match.summary}`);
      io.out(`  fix: ${match.fix.hint} (risk=${match.fix.risk}, needs_human=${match.fix.needs_human})`);
    }
    return 0;
  } catch (error) {
    io.err((error as Error).message);
    return 2;
  }
}

/* c8 ignore next 6 */
if (typeof require !== 'undefined' && require.main === module) {
  runCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${String(err)}\n`);
      process.exit(2);
    },
  );
}
