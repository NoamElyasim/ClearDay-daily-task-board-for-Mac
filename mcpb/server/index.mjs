// ClearDay's Desktop Extension entry point. It holds no server code of its
// own: it loads the MCP server that ships inside the installed ClearDay.app,
// so Claude Desktop gets the same tools, the same data source (the running
// app over clearday.sock, else tasks.json) and every update that comes with
// a new ClearDay. manifest.json runs it with ClearDay's own binary in Node
// mode, exactly as the claude_desktop_config.json entry does.
import { pathToFileURL } from 'node:url';

const SERVER = '/Applications/ClearDay.app/Contents/Resources/app.asar.unpacked/src/mcp/server.mjs';

await import(pathToFileURL(SERVER).href);
