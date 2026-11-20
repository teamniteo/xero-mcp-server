#!/usr/bin/env node

// Imports are dynamic so that `login` runs without the server's environment
// checks, which fire when the Xero client module loads.
const main = async () => {
  if (process.argv[2] === "login") {
    const { login } = await import("./auth/login.js");
    await login();
    return;
  }

  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const { XeroMcpServer } = await import("./server/xero-mcp-server.js");
  const { ToolFactory } = await import("./tools/tool-factory.js");
  const { writeMode } = await import("./helpers/write-mode.js");

  writeMode(); // refuse to start on an unknown XERO_WRITE_MODE

  if (process.env.XERO_AUTH === "keychain") {
    // Fail at start, not on the first tool call: a missing login or an org
    // name that does not match should stop the server outright.
    const { xeroClient } = await import("./clients/xero-client.js");
    await xeroClient.authenticate();
  }

  const server = XeroMcpServer.GetServer();
  ToolFactory(server);
  const transport = new StdioServerTransport();
  await server.connect(transport);
};

main().catch((error) => {
  console.error("Error:", error instanceof Error ? error.message : error);
  process.exit(1);
});
