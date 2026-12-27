export {
  MCP_TOOLS,
  getPackageVersion,
  handleMcpRequest,
  parseAllowRootArgs,
  startMcpStdioServer,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpServerOptions,
} from './mcpServer';

import { parseAllowRootArgs, startMcpStdioServer } from './mcpServer';

/* c8 ignore next 4 */
if (typeof require !== 'undefined' && require.main === module) {
  const allowRoots = parseAllowRootArgs(process.argv.slice(2));
  void startMcpStdioServer({ allowRoots });
}
