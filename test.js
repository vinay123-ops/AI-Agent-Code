import axios from "axios";

const MCP_URL = "http://localhost:3000";

async function listTools() {
  try {
    const response = await axios.post(MCP_URL, {
      jsonrpc: "2.0",
      id: 1,
      method: "list_tools",
      params: {},
    });

    console.log("🧰 Tools available:");
    console.log(JSON.stringify(response.data, null, 2));
  } catch (err) {
    console.error("❌ Error listing tools:", err.message);
  }
}

async function callTool(toolName, params = {}) {
  try {
    const response = await axios.post(MCP_URL, {
      jsonrpc: "2.0",
      id: 2,
      method: "call_tool",
      params: { name: toolName, arguments: params },
    });

    console.log(`🔧 Tool "${toolName}" result:`);
    console.log(JSON.stringify(response.data, null, 2));
  } catch (err) {
    console.error("❌ Error calling tool:", err.message);
  }
}

async function main() {
  console.log("🚀 Connecting to Desktop Commander MCP (HTTP mode)...");
  await listTools();

  // Example of calling a tool if you know the name:
  // await callTool("search_files", { query: "project" });
}

main();
