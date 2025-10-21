import { z } from 'zod';
import axios from 'axios';
import { initializeAgentExecutorWithOptions } from "langchain/agents";
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { DynamicTool } from '@langchain/core/tools';
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { resolve } from 'path';
import { access, constants } from 'fs/promises';

// Input / output validation
const inputSchema = z.object({ prompt: z.string().min(1) });
const outputSchema = z.object({ result: z.string() });

// Custom LLM extending BaseChatModel
class CustomLLM extends BaseChatModel {
  constructor(params = {}) {
    super(params);
  }

  _llmType() {
    return 'custom_llm';
  }

  async _generate(messages, options) {
    const prompt = messages
      .map((message) => {
        if (message instanceof HumanMessage) return `User: ${message.content}`;
        if (message instanceof AIMessage) return `Assistant: ${message.content}`;
        return `${message.role}: ${message.content}`;
      })
      .join('\n');

    const result = await this.invoke(prompt);
    return { generations: [{ text: result.content, message: result }] };
  }

  async invoke(input) {
    let prompt;
    if (Array.isArray(input)) {
      prompt = input
        .map((msg) => {
          if (typeof msg === 'string') return msg;
          return msg.content || JSON.stringify(msg);
        })
        .join('\n');
    } else if (typeof input === 'string') {
      prompt = input;
    } else {
      prompt = input.content || JSON.stringify(input);
    }

    try {
      inputSchema.parse({ prompt });
      const res = await axios.post('http://172.30.43.176:8000/generate', { text: prompt });
      let raw = res.data.output ?? JSON.stringify(res.data ?? {});

      // Post-process to enforce ReAct format if needed
      if (!raw.includes('Action:') && !raw.includes('Final Answer:')) {
        const htmlMatch = raw.match(/```html\n([\s\S]*?)\n```/) || raw.match(/<!DOCTYPE html>[\s\S]*<\/html>/);
        const cssMatch = raw.match(/```css\n([\s\S]*?)\n```/);
        if (htmlMatch && cssMatch) {
          raw = `
Action: write_file
Action Input: {"path": "./dashboard/index.html", "content": ${JSON.stringify(htmlMatch[1] || htmlMatch[0])}}
Action: write_file
Action Input: {"path": "./dashboard/styles.css", "content": ${JSON.stringify(cssMatch[1])}}
Final Answer: Dashboard created and saved to ./dashboard/index.html and ./dashboard/styles.css
          `;
        } else {
          raw = `Final Answer: Error: Could not parse HTML and CSS from output.`;
        }
      }

      const result = outputSchema.parse({ result: raw }).result;
      return new AIMessage(result);
    } catch (err) {
      console.error('LLM API or validation error:', err.message);
      return new AIMessage(`Error: ${err.message}`);
    }
  }

  getNumTokens(text) {
    return text.length;
  }

  bind() {
    return this;
  }

  bindTools(tools, toolBindingConfig) {
    return this;
  }
}

const llm = new CustomLLM({});

// MCP Client setup
class MCPClient {
  constructor() {
    this.mcp = new Client({ name: "local-mcp-client", version: "1.0.0" });
    this.transport = null;
  }

  async connect() {
    console.log("🚀 Starting Desktop Commander MCP via npx...");
    try {
      this.transport = new StdioClientTransport({
        command: "npx",
        args: ["-y", "@wonderwhy-er/desktop-commander@latest"],
        timeout: 300000, // 5 minutes for connection
      });
      await this.mcp.connect(this.transport);
      console.log("✅ MCP client connected via stdio.");
      return true;
    } catch (err) {
      console.error("❌ Failed to connect to MCP server:", err.message);
      return false;
    }
  }

  async callTool(name, args = {}, timeout = 300000) { // Increased tool timeout
    console.log(`⚙️ Calling MCP tool: ${name} with args:`, args);
    try {
      const result = await Promise.race([
        this.mcp.callTool(name, args),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`MCP tool ${name} timed out after ${timeout}ms`)), timeout)
        ),
      ]);
      console.log(`📤 MCP tool result:`, result);
      return result.content || JSON.stringify(result);
    } catch (err) {
      console.error(`❌ MCP tool error for ${name}:`, err);
      throw err;
    }
  }
}

// Initialize MCP client
const mcpClient = new MCPClient();
const connected = await mcpClient.connect();
if (!connected) {
  console.error('Failed to connect to MCP server. Exiting.');
  process.exit(1);
}

// Wrap key MCP tools as LangChain DynamicTools
const readFileTool = new DynamicTool({
  name: 'read_file',
  description: 'Reads the content of a file at the given path.',
  func: async (inputString) => {
    const args = { path: inputString };
    return await mcpClient.callTool('read_file', args);
  },
  schema: z.object({ path: z.string() }),
});

const writeFileTool = new DynamicTool({
  name: 'write_file',
  description: 'Writes content to a file at the given path.',
  func: async (inputString) => {
    try {
      const args = JSON.parse(inputString);
      return await mcpClient.callTool('write_file', args);
    } catch {
      return 'Error: Input must be JSON like {"path": "./src/index.js", "content": "new content"}';
    }
  },
  schema: z.object({
    path: z.string(),
    content: z.string(),
  }),
});

const listDirectoryTool = new DynamicTool({
  name: 'list_directory',
  description: 'Lists files in a directory.',
  func: async (inputString) => {
    const args = { path: inputString };
    return await mcpClient.callTool('list_directory', args);
  },
  schema: z.object({ path: z.string() }),
});

const createDirectoryTool = new DynamicTool({
  name: 'create_directory',
  description: 'Creates a directory at the given path if it does not exist.',
  func: async (inputString) => {
    const args = { path: inputString };
    return await mcpClient.callTool('create_directory', args);
  },
  schema: z.object({ path: z.string() }),
});

let mcpTools = [readFileTool, writeFileTool, listDirectoryTool, createDirectoryTool];
try {
  const toolsResponse = await mcpClient.mcp.listTools();
  const allMcpTools = toolsResponse.tools || [];
  console.log("🧩 Available MCP tools:", allMcpTools.map(t => t.name));
} catch (err) {
  console.error("❌ Failed to load MCP tool list:", err.message);
}

// Build ReAct-style agent
const toolDescriptions = mcpTools.map(t => `${t.name}: ${t.description}`).join('\n');
const agentPrompt = `You are a coding assistant with access to these tools:
${toolDescriptions}

To complete tasks, follow this exact ReAct format:
1. If a tool is needed, output:
   Action: tool_name
   Action Input: {"key": "value"}
2. After tool execution, provide the final response:
   Final Answer: [your response]

For the user task, generate the requested code or content, then use the appropriate tool (e.g., write_file to save files). If no tool is needed, provide the result directly in the Final Answer.

User task:
{prompt}`;

const executor = await initializeAgentExecutorWithOptions(mcpTools, llm, {
  agentType: "zero-shot-react-description",
  verbose: true,
});

// Run the agent
async function run() {
  console.log('Starting LangChain agent with MCP tools...');

  const userPrompt = `
Create a responsive admin dashboard using HTML and CSS, saving them as separate files.
The layout should include:
- A top navigation bar with a text-based logo (no images) and profile section (name and role).
- A sidebar with navigation links (Dashboard, Users, Analytics, Settings).
- A main content area with:
  - Four small metric cards (e.g., Total Users, Revenue).
  - A section with placeholder divs for charts.
  - A table showing "Recent Transactions" with columns for ID, Date, Amount.
Style it using CSS Grid and Flexbox with modern, flat colors (e.g., blues, purples), hover effects, and responsive design for mobile (e.g., sidebar collapses to horizontal menu).

Steps:
1. Ensure the ./dashboard directory exists using the create_directory tool.
2. Generate HTML that includes a <link rel="stylesheet" href="styles.css"> to reference the CSS file.
3. Generate CSS for the dashboard styling.
4. Save the HTML to ./dashboard/index.html using the write_file tool.
5. Save the CSS to ./dashboard/styles.css using the write_file tool.

Use this exact ReAct format for tool calls:
Action: tool_name
Action Input: {"key": "value"}
Final Answer: [your response]

Example:
Action: create_directory
Action Input: {"path": "./dashboard"}
Action: write_file
Action Input: {"path": "./dashboard/index.html", "content": "<html>...</html>"}
Action: write_file
Action Input: {"path": "./dashboard/styles.css", "content": "body {...}"}
Final Answer: Dashboard created and saved to ./dashboard/index.html and ./dashboard/styles.css
`;

  try {
    // Convert relative path to absolute path
    const dashboardPath = resolve('./dashboard');

    // Check file system permissions
    try {
      await access(dashboardPath, constants.W_OK);
      console.log('✅ Write permissions confirmed for ./dashboard');
    } catch {
      console.warn('⚠️ No write permissions for ./dashboard or directory does not exist. Attempting to create...');
      // Try list_directory first to avoid unnecessary create_directory
      try {
        await mcpClient.callTool('list_directory', { path: dashboardPath });
        console.log('✅ ./dashboard directory already exists.');
      } catch (listErr) {
        console.warn('⚠️ list_directory failed:', listErr.message);
        // Attempt to create directory
        try {
          await mcpClient.callTool('create_directory', { path: dashboardPath });
          console.log('✅ Created ./dashboard directory.');
        } catch (createErr) {
          console.error('❌ create_directory failed:', createErr.message);
          throw new Error('Cannot proceed without ./dashboard directory.');
        }
      }
    }

    const result = await executor.call({ input: userPrompt });
    console.log("✅ Agent final output:", result.output);
    if (!result.output.includes('Dashboard created and saved')) {
      console.error('Agent failed to write files. Check agent output.');
    }
  } catch (err) {
    console.error('Agent invocation error:', err.message);
    console.error(err.stack);
  }
}

run().catch(console.error);