import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { delimiter, isAbsolute, join } from 'path';

/**
 * Three ways to run git:
 * - read: does not run hooks, diff programs, monitors or helpers that a repository configures. The only runner the CLI
 *   and MCP server may use. `git status` still runs content filters, so they must not call it.
 * - network: fetch and push. Uses the user's ssh, proxy and credential setup; only for actions in a trusted workspace.
 * - write: commits and HEAD moves. Behaves like the user's own git: hooks run and commits are signed as configured.
 */
export type GitMode = 'read' | 'network' | 'write';

export interface GitRunOptions {
  timeout?: number;
  signal?: AbortSignal;
  /** Text piped to stdin. */
  input?: string;
  maxBuffer?: number;
  /** Extra variables, applied last. Never pass repository-supplied values. */
  env?: Record<string, string>;
  /** Extra `key=value` settings for this call. They win over the repository's config. */
  config?: string[];
  /** Let a read download missing objects in a partial clone. Trusted workspaces only. */
  allowLazyFetch?: boolean;
}

/** Why the runner stopped git itself. */
export type GitStopCause = 'cancelled' | 'timeout' | 'too_large';

export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stdout: string,
    readonly stderr: string,
    readonly cause?: GitStopCause,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

const COMMON_CONFIG = ['--no-pager', '-c', 'core.pager=cat', '-c', 'protocol.ext.allow=never'];

const MODE_CONFIG: Record<GitMode, string[]> = {
  read: [
    '--no-replace-objects',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'diff.external=',
    '-c',
    'diff.relative=false',
    '-c',
    'log.showSignature=false',
    '-c',
    'gpg.program=false',
    '-c',
    'i18n.logOutputEncoding=UTF-8',
  ],
  network: [],
  write: [],
};

const DEFAULT_TIMEOUT_MS: Record<GitMode, number> = {
  read: 120_000,
  network: 180_000,
  // Hooks may run linters or tests.
  write: 10 * 60_000,
};

const MAX_BUFFER = 64 * 1024 * 1024;
const MAX_ERROR_CHARS = 600;
/** How long a write may keep its pipes open after git exits, for example a hook that left a watcher running. */
const WRITE_DRAIN_MS = 300;

/** Variables that would point git at another repository than the one we were asked to change. */
const REPO_ENV = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CEILING_DIRECTORIES',
]);

export function buildGitEnv(mode: GitMode, allowLazyFetch = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (REPO_ENV.has(upper)) continue;
    if (mode === 'read' && (upper.startsWith('GIT_') || upper === 'SSH_ASKPASS')) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_PAGER = 'cat';
  if (mode === 'read') {
    env.GIT_OPTIONAL_LOCKS = '0';
    if (!allowLazyFetch) {
      env.GIT_NO_LAZY_FETCH = '1';
      // Git before 2.45 ignores the variable above; without a transport it cannot run the remote's commands.
      env.GIT_ALLOW_PROTOCOL = 'none';
    }
    env.LC_ALL = 'C';
    env.LC_MESSAGES = 'C';
  } else {
    // No terminal is attached, so an editor would hang.
    env.GIT_EDITOR = 'true';
    env.GIT_SEQUENCE_EDITOR = 'true';
  }
  return env;
}

let gitBinary: string | null = null;

/** Use a specific git executable, such as VS Code's machine-level `git.path`. Null restores the lookup. */
export function setGitBinary(path: string | null): void {
  gitBinary = path;
}

function resolveGitBinary(): string {
  if (gitBinary) return gitBinary;
  gitBinary = 'git';
  if (process.platform === 'win32') {
    // Windows also searches the working directory, so a repository could ship its own git.exe.
    const pathValue = Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
    for (const dir of pathValue.split(delimiter)) {
      const candidate = join(dir.replace(/^"|"$/g, ''), 'git.exe');
      if (isAbsolute(candidate) && existsSync(candidate)) {
        gitBinary = candidate;
        break;
      }
    }
  }
  return gitBinary;
}

function describeFailure(mode: GitMode, code: number | null, stdout: string, stderr: string): string {
  // Read output is repository content and must not leak into messages; merges report conflicts on stdout.
  const text = (stderr.trim() || (mode === 'read' ? '' : stdout.trim())).trim();
  if (!text) return `git exited with code ${code ?? 'unknown'}`;
  if (text.length <= MAX_ERROR_CHARS) return text;
  // Hooks print progress first and the reason last.
  return mode === 'write' ? `…${text.slice(-MAX_ERROR_CHARS)}` : `${text.slice(0, MAX_ERROR_CHARS)}…`;
}

export function runGit(mode: GitMode, cwd: string, args: string[], options: GitRunOptions = {}): Promise<string> {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS[mode];
  const maxBuffer = options.maxBuffer ?? MAX_BUFFER;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new GitError('git was cancelled', null, '', '', 'cancelled'));
      return;
    }
    const extraConfig = (options.config ?? []).flatMap((entry) => ['-c', entry]);
    const child = spawn(resolveGitBinary(), [...COMMON_CONFIG, ...MODE_CONFIG[mode], ...extraConfig, ...args], {
      cwd,
      env: { ...buildGitEnv(mode, options.allowLazyFetch), ...options.env },
      windowsHide: true,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let stopped: { cause: GitStopCause; message: string } | null = null;
    let settled = false;
    let drainTimer: NodeJS.Timeout | null = null;

    const stop = (cause: GitStopCause, message: string) => {
      stopped ??= { cause, message };
      child.kill();
    };
    const onAbort = () => stop('cancelled', 'git was cancelled');
    const timer = setTimeout(() => stop('timeout', `git timed out after ${Math.round(timeout / 1000)} s`), timeout);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (code: number | null, failure?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      options.signal?.removeEventListener('abort', onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (failure) reject(new GitError(failure.message, code, stdout, stderr));
      else if (stopped) reject(new GitError(stopped.message, code, stdout, stderr, stopped.cause));
      else if (code !== 0) reject(new GitError(describeFailure(mode, code, stdout, stderr), code, stdout, stderr));
      else resolve(stdout);
    };
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBuffer) stop('too_large', 'git output is too large');
      else target.push(chunk);
    };
    child.stdout?.on('data', collect(out));
    child.stderr?.on('data', collect(err));
    child.on('error', (error) => finish(null, error));
    child.on('close', (code) => finish(code));
    child.on('exit', (code) => {
      if (mode !== 'read' || stopped) drainTimer = setTimeout(() => finish(code), WRITE_DRAIN_MS);
    });
    if (options.input !== undefined) {
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(options.input);
    }
  });
}
