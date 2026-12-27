import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, MCP_TOOLS } from '../src/mcp';

const repos: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gnl-mcp-'));
  repos.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test User');
  git(dir, 'config', 'user.email', 'test@example.com');
  return dir;
}

afterEach(() => {
  while (repos.length) {
    try {
      rmSync(repos.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // ignore transient Windows handle release
    }
  }
});

describe('MCP stdio server', () => {
  it('handles initialize, notifications, ping, tools/list and error codes', async () => {
    const init = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init?.result).toMatchObject({ serverInfo: { name: 'git-network-live' } });

    expect(await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect((await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'ping' }))?.result).toEqual({});

    const list = await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    expect((list?.result as { tools: typeof MCP_TOOLS }).tools.map((t) => t.name)).toEqual([
      'health',
      'findings',
      'explain',
    ]);

    const badMethod = await handleMcpRequest({ jsonrpc: '2.0', id: 4, method: 'nope' });
    expect(badMethod?.error?.code).toBe(-32601);

    const badTool = await handleMcpRequest({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'write' } });
    expect(badTool?.error?.code).toBe(-32602);

    // Non-object / null JSON-RPC requests return -32600 instead of throwing
    expect((await handleMcpRequest(null))?.error?.code).toBe(-32600);
    expect((await handleMcpRequest(42))?.error?.code).toBe(-32600);

    // Protocol version negotiation & readOnlyHint annotations
    const init2025 = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    expect((init2025?.result as { protocolVersion: string }).protocolVersion).toBe('2025-03-26');
    expect(MCP_TOOLS.every((t) => t.annotations.readOnlyHint === true)).toBe(true);
  });

  it('supports deep scan in findings/explain and enforces allowRoots containment', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'add env');

    const findingsDeep = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'findings', arguments: { repo, deep: true, rule: 'secret-like-path' } },
    });
    const deepPage = JSON.parse((findingsDeep?.result as { content: Array<{ text: string }> }).content[0].text);
    expect(deepPage.items).toHaveLength(1);
    const deepId = deepPage.items[0].id;

    const explainDeep = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'explain', arguments: { repo, id: deepId, deep: true } },
    });
    expect(JSON.parse((explainDeep?.result as { content: Array<{ text: string }> }).content[0].text).item.id).toBe(
      deepId,
    );

    const allowedOther = mkdtempSync(join(tmpdir(), 'gnl-mcp-other-'));
    repos.push(allowedOther);
    const blocked = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'health', arguments: { repo } },
      },
      { allowRoots: [allowedOther] },
    );
    expect((blocked?.result as { isError: boolean; content: Array<{ text: string }> }).isError).toBe(true);
    expect((blocked?.result as { content: Array<{ text: string }> }).content[0].text).toContain(
      'outside allowed roots',
    );
  });

  it('executes health, findings and explain tools against a real git repository', async () => {
    const repo = initRepo();
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'root');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'empty trigger');

    const healthRes = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'health', arguments: { repo } },
    });
    const health = JSON.parse((healthRes?.result as { content: Array<{ text: string }> }).content[0].text);
    expect(health.v).toBe(1);
    expect(health.counts.info).toBe(1);

    const findingsRes = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'findings', arguments: { repo, min_severity: 'info' } },
    });
    const page = JSON.parse((findingsRes?.result as { content: Array<{ text: string }> }).content[0].text);
    expect(page.items).toHaveLength(1);
    const id = page.items[0].id;

    const explainRes = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'explain', arguments: { repo, id } },
    });
    expect(JSON.parse((explainRes?.result as { content: Array<{ text: string }> }).content[0].text).item.id).toBe(id);

    const missingId = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'explain', arguments: { repo, id: 'f-000000' } },
    });
    expect((missingId?.result as { isError: boolean }).isError).toBe(true);

    const noId = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'explain', arguments: { repo } },
    });
    expect((noId?.result as { isError: boolean }).isError).toBe(true);

    const notRepo = mkdtempSync(join(tmpdir(), 'gnl-mcp-no-'));
    repos.push(notRepo);
    const errRes = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'health', arguments: { repo: notRepo } },
    });
    expect((errRes?.result as { isError: boolean }).isError).toBe(true);
  });
});
