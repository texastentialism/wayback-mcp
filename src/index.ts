#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

// stdout is reserved for MCP framing; log only to stderr.
const server = createServer();
await server.connect(new StdioServerTransport());
console.error('wayback MCP server ready on stdio');
