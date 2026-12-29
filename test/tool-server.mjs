// A minimal MCP server for the tests, with one tool that says hello.
import readline from "node:readline";

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const TOOL = {
  name: "greet",
  description: "Greets someone",
  inputSchema: {
    type: "object",
    title: "Greeting",
    properties: { name: { type: ["string", "null"], format: "name", default: "you" } },
  },
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "hello", version: "1" },
      },
    });
  } else if (method === "tools/list") send({ id, result: { tools: [TOOL] } });
  else if (method === "tools/call")
    send({ id, result: { content: [{ type: "text", text: `Hello, ${params.arguments.name}!` }] } });
  else if (id !== undefined) send({ id, result: {} });
});
