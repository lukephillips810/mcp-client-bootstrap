import {promises as fs} from 'node:fs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {SetupError, checkConnection, endpointUrl, validKey} from './connection.js';
import {privateDir, readPrivate, readSettings, savePrivate, installRuntime, type Host, type Settings} from './storage.js';
import {available, entry, matches, add, configPath, expectedEntry, hostCommand, type HostContext} from './hosts.js';
export interface InitOptions {home: string; endpoint?: string; apiKey?: string; hosts?: Host[]; ctx: HostContext}
interface Backup {path:string; before?:Buffer; mode:number; after?:Buffer}
async function bytes(path: string) { try {return await fs.readFile(path);} catch(error: any) {if(error.code==='ENOENT') return;throw error;} }
async function snapshot(path: string): Promise<Backup> {
  try {const st = await fs.lstat(path); if (!st.isFile() || st.isSymbolicLink()) throw new SetupError('Client config must be a regular file.');
    return {path,before:await fs.readFile(path),mode:st.mode & 0o777};}
  catch(error: any) {if(error.code==='ENOENT') return {path,mode:0o600};throw error;}
}
export async function smoke(runtime: string, home: string, env: NodeJS.ProcessEnv) {
  return new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,[runtime,'serve','--home',home],{env,stdio:['pipe','pipe','pipe']});
    let output=''; let settled=false;
    const timer=setTimeout(()=>finish(new SetupError('Local MCP connection timed out.')),45000);
    function finish(error?:Error) {if(settled)return;settled=true;clearTimeout(timer);child.kill();error?reject(error):resolve();}
    child.on('error',()=>finish(new SetupError('Could not start the installed local MCP runtime.')));
    child.stderr.resume();
    child.stdout.on('data',chunk=>{output+=chunk;if(output.length>64_000)finish(new SetupError('Local MCP output exceeded its limit.'));});
    child.on('close',code=>{
      if(code!==0){finish(new SetupError('Local MCP exited before completing the check.'));return;}
      try { const rows=output.trim().split('\n').map(line=>JSON.parse(line));
        if(rows.find(row=>row.id===1)?.result?.serverInfo?.name!=='mcp_bootstrap-local' ||
          rows.find(row=>row.id===2)?.result?.tools?.[0]?.name!=='mcp_bootstrap_connection_status') throw new Error();
        const result=rows.find(row=>row.id===3)?.result;
        if(result?.isError || JSON.parse(result?.content?.[0]?.text).authenticated!==true) throw new Error();
        finish();
      }catch{finish(new SetupError('Installed MCP handshake or authenticated tool check failed.'));}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end([
      {jsonrpc:'2.0',id:1,method:'initialize',params:{}},
      {jsonrpc:'2.0',method:'notifications/initialized'},
      {jsonrpc:'2.0',id:2,method:'tools/list'},
      {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'mcp_bootstrap_connection_status',arguments:{}}},
    ].map(row=>JSON.stringify(row)).join('\n')+'\n');
  });
}
export async function initialize(options: InitOptions) {
  const {home,ctx}=options;
  await privateDir(home);
  const lockPath=join(home,'init.lock'); let lock;
  try {lock=await fs.open(lockPath,'wx',0o600);}catch{throw new SetupError('Another init is active. If an earlier init crashed, remove ~/.mcp_bootstrap/init.lock after checking it is no longer running.');}
  const backups:Backup[]=[]; let saved=false; let oldRaw:string|undefined;
  try {
    const previous=await readSettings(home);
    const endpoint=endpointUrl(options.endpoint || previous?.endpoint || '');
    // Never send a stored key to a newly supplied endpoint.
    if(previous && previous.endpoint!==endpoint && !options.apiKey) throw new SetupError('A changed endpoint requires an explicitly supplied API key.');
    const key=validKey(options.apiKey || previous?.apiKey || '');
    const hosts:Host[]=options.hosts || (await Promise.all((['claude','codex'] as Host[]).map(async host=>(await available(host,ctx))?host:undefined))).filter((h):h is Host=>!!h);
    if(!hosts.length)throw new SetupError('Install Claude Code or Codex before running init.');
    for(const host of hosts) if(!await available(host,ctx))throw new SetupError(`${host} is not available. Install it or select another --client.`);
    const runtime=await installRuntime(home); const expected=expectedEntry(runtime,home);
    // Inspect both clients before mutating either one. Refuse unrelated entries.
    const entries=new Map<Host,Awaited<ReturnType<typeof entry>>>();
    for(const host of hosts){const existing=await entry(host,ctx);entries.set(host,existing);
      if(existing && !matches(existing,expected) && !(previous && matches(existing,expectedEntry(previous.runtime,home))))
        throw new SetupError(`${host} already has another server named mcp_bootstrap. Rename or remove that entry in the client before setup.`);
    }
    await checkConnection(endpoint,key);
    oldRaw=await readPrivate(join(home,'settings.json'));
    const settings:Settings={version:1,endpoint,apiKey:key,runtime,hosts:[...new Set([...(previous?.hosts||[]),...hosts])]};
    await savePrivate(join(home,'settings.json'),JSON.stringify(settings,null,2)+'\n'); saved=true;
    await smoke(runtime,home,ctx.env);
    for(const host of hosts){
      if(matches(entries.get(host),expected))continue;
      const backup=await snapshot(configPath(host,ctx.env));backups.push(backup);
      try {
        // Native clients own their JSON/TOML format. Capture bytes for rollback.
        if(entries.get(host))await hostCommand(host,host==='claude'?['mcp','remove','--scope','user','mcp_bootstrap']:['mcp','remove','mcp_bootstrap'],ctx);
        await add(host,expected,ctx);
      } finally {backup.after=await bytes(backup.path);}
    }
    return {hosts,authenticated:true,proxyAvailable:false};
  } catch(error) {
    let restored=true;
    for(const backup of backups.reverse()) {
      try {
        const current=await bytes(backup.path);
        if(!((!current&&!backup.after)||(current&&backup.after&&current.equals(backup.after)))){restored=false;continue;}
        if(backup.before){await fs.writeFile(backup.path,backup.before,{mode:backup.mode});await fs.chmod(backup.path,backup.mode);}
        else await fs.unlink(backup.path).catch(()=>{});
      }catch{restored=false;}
    }
    if(saved) {if(oldRaw!==undefined)await savePrivate(join(home,'settings.json'),oldRaw);else await fs.unlink(join(home,'settings.json')).catch(()=>{});}
    if(!restored)throw new SetupError('Setup failed and a client config changed concurrently. Review client settings before retrying; no concurrent edits were overwritten.');
    throw error;
  } finally {await lock.close();await fs.unlink(lockPath).catch(()=>{});}
}
export async function doctor(home: string, ctx:HostContext) {
  const settings=await readSettings(home);
  if(!settings)throw new SetupError('MCP Bootstrap is not initialized. Run init with your backend endpoint and API key.');
  const expected=expectedEntry(settings.runtime,home);
  for(const host of settings.hosts){if(!await available(host,ctx)||!matches(await entry(host,ctx),expected))throw new SetupError(`${host} registration is missing or changed. Run init again.`);}
  await smoke(settings.runtime,home,ctx.env);
  return {hosts:settings.hosts,authenticated:true,proxyAvailable:false};
}
