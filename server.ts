import { createMCPServer, Tool } from '@modelcontextprotocol/sdk';
import express from 'express';
import axios from 'axios';

const app = express();
const port = 3000;

// Define tools
const tools: Tool[] = [
  {
    name: 'get_weather',
    description: 'Get current weather for a city',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
    async execute({ city }) {
      const res = await axios.get(`https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&current_weather=true`); // Replace with real API
      return { temperature: res.data.current_weather.temperature, city };
    },
  },
  {
    name: 'calculator',
    description: 'Perform basic math calculations',
    parameters: {
      type: 'object',
      properties: { expression: { type: 'string' } },
      required: ['expression'],
    },
    async execute({ expression }) {
      return { result: eval(expression) }; // Use a safe eval in production!
    },
  },
];

// Create MCP server
const mcpServer = createMCPServer({
  tools,
  // Add memories or other capabilities if needed
});

// Mount on Express
app.use('/mcp', mcpServer.handler);

app.listen(port, () => {
  console.log(`MCP server running at http://localhost:${port}/mcp`);
});