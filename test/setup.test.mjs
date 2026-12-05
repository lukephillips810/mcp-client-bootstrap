import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,stat,symlink,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {initialize,doctor} from '../dist/setup.js';
import {checkConnection,endpointUrl} from '../dist/connection.js';
import {readSettings} from '../dist/storage.js';
import {configPath} from '../dist/hosts.js';
import {backend,fixture,KEY} from './helpers.mjs';
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
async function run(args,env,input='') {
 return new Promise(resolve=>{const child=spawn(process.execPath,[cli,...args],{env});let stdout='',stderr='';
 child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);child.stdin.end(input);
 child.on('exit',code=>resolve({code,stdout,stderr}));});
}
test('registers clients with a synthetic stateless MCP endpoint without executing remote tools',async t=>{
 const f=await fixture(t),b=await backend(t);
 const result=await initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['claude','codex']});
 assert.equal(result.authenticated,true);assert.equal(result.proxyAvailable,false);
 assert.equal((await stat(join(f.home,'settings.json'))).mode&0o777,0o600);
 for(const h of result.hosts){const config=await readFile(configPath(h,f.ctx.env),'utf8');assert.ok(!config.includes(KEY));assert.ok(config.includes('keep me'));}
 await doctor(f.home,f.ctx);
 assert.ok(b.requests.every(r=>['initialize','notifications/initialized','tools/list'].includes(r.method)));
});
test('retry preserves runtime path and existing client bytes',async t=>{
 const f=await fixture(t),b=await backend(t);await initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['codex']});
 const path=configPath('codex',f.ctx.env),before=await readFile(path,'utf8'),runtime=(await readSettings(f.home)).runtime;
 await initialize({...f,hosts:['codex']});assert.equal(await readFile(path,'utf8'),before);assert.equal((await readSettings(f.home)).runtime,runtime);
});
test('rejects revoked/invalid key even though initialize and discovery are public',async t=>{
 const f=await fixture(t),b=await backend(t);
 await assert.rejects(initialize({...f,endpoint:b.endpoint,apiKey:'synthetic_revoked_test_key',hosts:['codex']}),/discovery failed/);
 assert.equal(await readSettings(f.home),undefined);
});
test('refuses backend that accepts anonymous calls',async t=>{
 const b=await backend(t,async(_req,body)=>Response.json({jsonrpc:'2.0',id:body.id,result:body.method==='initialize'?{protocolVersion:'2025-06-18'}:body.method==='tools/list'?{tools:['search_waypoints','fetch_waypoint','report_outcome'].map(name=>({name}))}: {content:[]}}));
 await assert.rejects(checkConnection(b.endpoint,KEY),/reject anonymous/);
});
test('never sends stored credentials to a changed endpoint',async t=>{
 const f=await fixture(t),b=await backend(t);await initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['codex']});
 const other=await backend(t);await assert.rejects(initialize({...f,endpoint:other.endpoint,hosts:['codex']}),/explicitly supplied/);assert.equal(other.requests.length,0);
});
test('rolls back both native config files and settings when second client fails after writing',async t=>{
 const f=await fixture(t),b=await backend(t);const initial=JSON.stringify({unrelated:'keep original',mcpServers:{other:{command:'other',args:[]}}});
 for(const h of ['claude','codex'])await writeFile(configPath(h,f.ctx.env),initial,{mode:0o600});
 f.ctx.env.MCP_BOOTSTRAP_TEST_FAIL='codex';
 await assert.rejects(initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['claude','codex']}),/command failed/);
 for(const h of ['claude','codex'])assert.equal(await readFile(configPath(h,f.ctx.env),'utf8'),initial);
 assert.equal(await readSettings(f.home),undefined);
});
test('preserves existing settings on failed key replacement',async t=>{
 const f=await fixture(t),b=await backend(t);await initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['codex']});
 const before=await readFile(join(f.home,'settings.json'),'utf8');
 await assert.rejects(initialize({...f,apiKey:'synthetic_bad_replacement',hosts:['codex']}));
 assert.equal(await readFile(join(f.home,'settings.json'),'utf8'),before);
});
test('does not overwrite an unrelated mcp_bootstrap entry',async t=>{
 const f=await fixture(t),b=await backend(t);const path=configPath('claude',f.ctx.env),original='{"mcpServers":{"mcp_bootstrap":{"command":"other","args":[]}}}';await writeFile(path,original);
 await assert.rejects(initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['claude']}),/another server/);assert.equal(await readFile(path,'utf8'),original);assert.equal(b.requests.length,0);
});
test('fails clearly for missing clients before network access',async t=>{
 const f=await fixture(t),b=await backend(t);f.ctx.commands.codex='/nonexistent-client';
 await assert.rejects(initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['codex']}),/not available/);assert.equal(b.requests.length,0);
});
test('rejects secret storage symlink without changing target',async t=>{
 const f=await fixture(t),b=await backend(t);await mkdir(f.home);const target=join(f.root,'target');await writeFile(target,'untouched');await symlink(target,join(f.home,'settings.json'));
 await assert.rejects(initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['codex']}),/safely read/);assert.equal(await readFile(target,'utf8'),'untouched');
});
test('rejects public-readable credential files',async t=>{
 const f=await fixture(t);await mkdir(f.home);await writeFile(join(f.home,'settings.json'),'{}',{mode:0o644});await assert.rejects(readSettings(f.home),/private regular file/);
});
test('init lock blocks concurrent mutation',async t=>{
 const f=await fixture(t);await mkdir(f.home);await writeFile(join(f.home,'init.lock'),'');await assert.rejects(initialize({...f}),/Another init/);
});
test('rejects unsafe endpoint schemes and credential-bearing URLs',()=>{
 for(const url of ['http://example.com/api/mcp','https://key@example.com','https://example.com/?key=x','file:///tmp/a','https://example.com/#x'])assert.throws(()=>endpointUrl(url));
 assert.equal(endpointUrl('http://127.0.0.1:123/api/mcp'),'http://127.0.0.1:123/api/mcp');
});
test('does not follow redirect with bearer credentials',async t=>{
 const b=await backend(t,async()=>new Response(null,{status:307,headers:{location:'https://example.com'}}));await assert.rejects(checkConnection(b.endpoint,KEY),/compatible MCP endpoint/);assert.equal(b.requests.length,1);
});
test('remote errors cannot echo credentials into diagnosis',async t=>{
 const b=await backend(t,async()=>Response.json({secret:KEY},{status:500}));try{await checkConnection(b.endpoint,KEY);assert.fail();}catch(error){assert.ok(!error.message.includes(KEY));}
});
test('offline backend fails without changing client config',async t=>{
 const f=await fixture(t);await assert.rejects(initialize({...f,endpoint:'http://127.0.0.1:1/api/mcp',apiKey:KEY,hosts:['codex']}),/compatible MCP/);assert.equal(await readSettings(f.home),undefined);
});
test('stdio discovery is honest and rejects tool arguments rather than forwarding content',async t=>{
 const f=await fixture(t);const messages=[{jsonrpc:'2.0',id:1,method:'initialize'},{jsonrpc:'2.0',id:2,method:'tools/list'},{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'mcp_bootstrap_connection_status',arguments:{source:'DO NOT SEND'}}}];
 const r=await run(['serve','--home',f.home],f.ctx.env,messages.map(x=>JSON.stringify(x)).join('\n')+'\n');assert.equal(r.code,0);
 const rows=r.stdout.trim().split('\n').map(x=>JSON.parse(x));assert.equal(rows[1].result.tools.length,1);assert.equal(rows[2].error.code,-32602);assert.ok(!r.stdout.includes('DO NOT SEND'));
});
test('CLI rejects key arguments without echoing them',async t=>{const f=await fixture(t);const r=await run(['init','--api-key',KEY],f.ctx.env);assert.equal(r.code,1);assert.ok(!r.stderr.includes(KEY));});
test('noninteractive CLI requests environment key and never pretends to install',async t=>{const f=await fixture(t);const r=await run(['init','--endpoint','https://example.com/api/mcp'],f.ctx.env);assert.equal(r.code,1);assert.match(r.stderr,/MCP_BOOTSTRAP_API_KEY/);});
test('doctor detects missing host registration',async t=>{
 const f=await fixture(t),b=await backend(t);await initialize({...f,endpoint:b.endpoint,apiKey:KEY,hosts:['codex']});await writeFile(configPath('codex',f.ctx.env),'{"mcpServers":{}}');await assert.rejects(doctor(f.home,f.ctx),/registration is missing/);
});
