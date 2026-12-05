import {checkConnection, PROTOCOL, VERSION} from './connection.js';
import {readSettings} from './storage.js';
const statusTool = {name:'mcp_bootstrap_connection_status', description:'Check the configured MCP Bootstrap MCP endpoint and API key without sending repository data. No remote tool execution or repository upload is performed.',
  inputSchema:{type:'object',properties:{},additionalProperties:false}, annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}};
export async function serve(home: string) {
  let pending = Buffer.alloc(0); let chain = Promise.resolve(); let initialized = false;
  const send = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
  async function handle(line: string) {
    let message: any;
    try { message = JSON.parse(line); } catch { send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON.'}}); return; }
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || Array.isArray(message) ||
        (message.id !== undefined && typeof message.id !== 'number' && typeof message.id !== 'string')) {
      send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request.'}}); return;
    }
    if (message.id === undefined) return;
    const ok = (result: unknown) => send({jsonrpc:'2.0',id:message.id,result});
    const fail = (code: number, text: string) => send({jsonrpc:'2.0',id:message.id,error:{code,message:text}});
    if (message.method === 'initialize') { initialized = true; ok({protocolVersion:PROTOCOL, capabilities:{tools:{}}, serverInfo:{name:'mcp_bootstrap-local',version:VERSION},
      instructions:'MCP Bootstrap connection is installed. Only connection diagnostics are available. Remote tools are not proxied.'}); return; }
    if (!initialized) { fail(-32000,'Initialize the MCP connection first.'); return; }
    if (message.method === 'ping') { ok({}); return; }
    if (message.method === 'tools/list') { ok({tools:[statusTool]}); return; }
    if (message.method === 'resources/list') { ok({resources:[]}); return; }
    if (message.method === 'prompts/list') { ok({prompts:[]}); return; }
    if (message.method !== 'tools/call') { fail(-32601,'Unknown method.'); return; }
    if (message.params?.name !== statusTool.name) { fail(-32602,'Unknown tool.'); return; }
    const args = message.params.arguments ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) { fail(-32602,'This tool takes no arguments.'); return; }
    try {
      const settings = await readSettings(home);
      if (!settings) throw new Error();
      ok({content:[{type:'text',text:JSON.stringify(await checkConnection(settings.endpoint,settings.apiKey))}],isError:false});
    } catch { ok({content:[{type:'text',text:'Connection check failed. Run mcp_bootstrap doctor for a local diagnosis.'}],isError:true}); }
  }
  process.stdin.on('data', (data: Buffer) => {
    pending = Buffer.concat([pending,data]);
    if (pending.length > 64_000) { process.stdin.destroy(); process.exitCode=1; return; }
    let index: number;
    while ((index=pending.indexOf(10)) >= 0) {
      const line=pending.subarray(0,index).toString('utf8');pending=pending.subarray(index+1);
      if (line.trim()) chain=chain.then(()=>handle(line)).catch(()=>{process.exitCode=1;});
    }
  });
  await new Promise<void>(resolve => process.stdin.on('end',()=>{void chain.then(resolve);}).on('close',()=>{void chain.then(resolve);}));
}
