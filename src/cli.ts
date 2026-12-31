import { parseArgs } from 'util';
import {
  buildHealthReport,
  meetsSeverity,
  paginateFindings,
  sanitizeUntrusted,
  sortFindings,
  VALID_RULE_IDS,
  type Severity,
} from './findings';
import { runDeepScan } from './deepScan';
import { openRepository } from './repoAccess';
import { analyzeRepository } from './historyScan';
import { collectRepoSnapshot } from './snapshotCollector';
import { getPackageVersion, safeErrorText, startMcpStdioServer } from './mcpServer';

const VALID_SEVERITIES = new Set<Severity>(['info', 'warn', 'error']);
const VALID_RULE_SET = new Set<string>(VALID_RULE_IDS);

function parseSeverity(value: string | undefined, flag: string): Severity | undefined {
  if (value === undefined) return undefined;
  if (!VALID_SEVERITIES.has(value as Severity)) {
    throw new Error(`Invalid ${flag}: "${value}" (expected info, warn, or error)`);
  }
  return value as Severity;
}

function parsePositiveIntFlag(value: string | undefined, flag: string, fallback: number, max = 100_000): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid ${flag}: "${value}" (expected positive integer)`);
  }
  const n = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) {
    throw new Error(`Invalid ${flag}: "${value}" (expected integer between 1 and ${max})`);
  }
  return n;
}

const HELP_TEXT = `Usage:
  git-network-live health   [--repo .] [--limit 2000] [--deep] [--json] [--fail-on warn|error]
  git-network-live findings [--repo .] [--limit 20] [--scan-limit 2000] [--deep] [--min-severity info|warn|error] [--rule id] [--cursor c] [--json] [--fail-on warn|error]
  git-network-live explain  <finding-id> [--repo .] [--limit 2000] [--deep] [--json]
  git-network-live mcp      [--allow-root <dir>] Start read-only MCP server over stdio
  git-network-live --version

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
        'scan-limit': { type: 'string' },
        'min-severity': { type: 'string' },
        rule: { type: 'string' },
        cursor: { type: 'string' },
        'fail-on': { type: 'string' },
        'allow-root': { type: 'string', multiple: true },
        version: { type: 'boolean', short: 'v', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    io.err(safeErrorText(error));
    io.err(HELP_TEXT);
    return 2;
  }

  const values = parsed.values as {
    repo: string;
    json: boolean;
    deep: boolean;
    limit?: string;
    'scan-limit'?: string;
    'min-severity'?: string;
    rule?: string;
    cursor?: string;
    'fail-on'?: string;
    'allow-root'?: string[];
    version: boolean;
    help: boolean;
  };

  if (values.version) {
    io.out(getPackageVersion());
    return 0;
  }

  if (values.help || parsed.positionals.length === 0) {
    io.out(HELP_TEXT);
    return values.help ? 0 : 2;
  }

  const [command, arg1] = parsed.positionals;
  if (command === 'mcp') {
    const allowRoots = values['allow-root'] && values['allow-root'].length > 0 ? values['allow-root'] : [process.cwd()];
    await startMcpStdioServer({ allowRoots });
    return 0;
  }
  if (command !== 'health' && command !== 'findings' && command !== 'explain') {
    io.err(`Unknown command: "${sanitizeUntrusted(command)}"`);
    io.err(HELP_TEXT);
    return 2;
  }

  try {
    const failOn = parseSeverity(values['fail-on'], '--fail-on');
    const minSeverity = parseSeverity(values['min-severity'], '--min-severity');

    if (values.rule !== undefined && !VALID_RULE_SET.has(values.rule)) {
      throw new Error(`Unknown --rule: "${values.rule}" (valid: ${VALID_RULE_IDS.join(', ')})`);
    }
    if (values.cursor !== undefined && !/^\d+$/.test(values.cursor)) {
      throw new Error(`Invalid --cursor: "${values.cursor}" (expected non-negative integer)`);
    }

    if (command === 'explain' && !arg1) {
      io.err('Missing <finding-id> argument for explain');
      return 2;
    }

    const scanLimit =
      command === 'findings'
        ? parsePositiveIntFlag(values['scan-limit'], '--scan-limit', 2000, 10_000)
        : parsePositiveIntFlag(values.limit, '--limit', 2000, 10_000);
    const { repoPath, git } = await openRepository(values.repo);
    const snapshot = await collectRepoSnapshot(repoPath, { limit: scanLimit, git });
    const base = await analyzeRepository(snapshot, git);
    let findings = base.findings;
    let skipped = base.skipped;
    if (values.deep) {
      const deep = await runDeepScan(snapshot, { includeConflictForecast: true, git });
      findings = sortFindings([...findings, ...deep.findings]);
      skipped = [...skipped, ...deep.skipped];
    } else {
      skipped = [
        ...skipped,
        { rule: 'tree-scan', why: 'opt_in' },
        { rule: 'history-scan', why: 'opt_in' },
        { rule: 'conflict-forecast', why: 'opt_in' },
      ];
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
      const pageLimit = parsePositiveIntFlag(values.limit, '--limit', 20, 100);
      const allFiltered = paginateFindings(findings, {
        minSeverity,
        rule: values.rule,
        limit: Math.max(1, findings.length),
      });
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
      return failOn && meetsSeverity(allFiltered.items, failOn) ? 1 : 0;
    }

    // explain
    const match = findings.find((f) => f.id === arg1);
    if (!match) {
      const hint = values.deep ? '' : ' (if this is a deep-scan finding, re-run with --deep)';
      io.err(`Finding not found: ${sanitizeUntrusted(arg1)}${hint}`);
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
    io.err(safeErrorText(error));
    return 2;
  }
}

/* c8 ignore next 6 */
if (typeof require !== 'undefined' && require.main === module) {
  runCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`${safeErrorText(err)}\n`);
      process.exit(2);
    },
  );
}
