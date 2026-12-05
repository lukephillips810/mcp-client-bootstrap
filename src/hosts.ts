import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {promises as fs} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {SetupError} from './connection.js';
import type {Host} from './storage.js';
const exec = promisify(execFile);
export interface HostContext {env: NodeJS.ProcessEnv; cwd: string; commands?: Partial<Record<Host,string>>}
export interface Entry {command: string; args: string[]; enabled?: boolean}
export const expectedEntry = (runtime: string, home: string): Entry => ({command:process.execPath,args:[runtime,'serve','--home',home]});
export function configPath(host: Host, env: NodeJS.ProcessEnv) {
  const home = env.HOME || homedir();
  return host === 'codex' ? join(env.CODEX_HOME || join(home,'.codex'),'config.toml') :
    env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR,'.claude.json') : join(home,'.claude.json');
}
export async function hostCommand(host: Host, args: string[], ctx: HostContext) {
  try { return (await exec(ctx.commands?.[host] || host,args,{env:ctx.env,cwd:ctx.cwd,timeout:15000,maxBuffer:512_000})).stdout; }
  catch { throw new SetupError(`${host} command failed. Check that the client is installed and its configuration is valid.`); }
}
export async function available(host: Host, ctx: HostContext) {
  try { await hostCommand(host,['--version'],ctx); return true; } catch { return false; }
}
export async function entry(host: Host, ctx: HostContext): Promise<Entry | undefined> {
  if (host === 'codex') {
    try { const rows = JSON.parse(await hostCommand(host,['mcp','list','--json'],ctx));
      if (!Array.isArray(rows)) throw new Error();
      const row = rows.find(row => row.name === 'mcp_bootstrap');
      return row ? {command:row.transport?.command, args:row.transport?.args, enabled:row.enabled} : undefined;
    } catch { throw new SetupError('Cannot read Codex MCP configuration. Repair it before running init.'); }
  }
  try { const data = JSON.parse(await fs.readFile(configPath(host,ctx.env),'utf8'));
    return data.mcpServers?.mcp_bootstrap;
  } catch(error: any) { if (error.code === 'ENOENT') return; throw new SetupError('Cannot read Claude Code configuration. Repair it before running init.'); }
}
export function matches(a: Entry | undefined, b: Entry) { return !!a && a.enabled !== false && a.command === b.command && JSON.stringify(a.args) === JSON.stringify(b.args); }
export async function add(host: Host, value: Entry, ctx: HostContext) {
  const args = host === 'claude' ? ['mcp','add','--transport','stdio','--scope','user','mcp_bootstrap','--',value.command,...value.args] : ['mcp','add','mcp_bootstrap','--',value.command,...value.args];
  await hostCommand(host,args,ctx);
  if (!matches(await entry(host,ctx),value)) throw new SetupError(`${host} did not save the expected MCP Bootstrap command.`);
}
