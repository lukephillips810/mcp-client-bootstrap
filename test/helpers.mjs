import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
export const KEY='synthetic_disposable_test_key_only';
export async function backend(t, override) {
 const requests=[];
 const server=createServer(async(req,res)=>{
  try {
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=JSON.parse(raw);requests.push(body);
   const request=new Request('http://localhost/mcp',{method:'POST',headers:req.headers,body:raw});
   const result=body.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'synthetic',version:'1'}}:{tools:[]};
   if(body.method==='notifications/initialized' && !override){res.writeHead(202);res.end();return;}
   const response=override?await override(request,body):body.method!=='initialize'&&req.headers.authorization!==`Bearer ${KEY}`?new Response(null,{status:401}):Response.json({jsonrpc:'2.0',id:body.id,result});
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());
  }catch{res.writeHead(500);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return {endpoint:`http://127.0.0.1:${server.address().port}/mcp`,requests};
}
export async function fixture(t, real=false) {
  const root=await mkdtemp(join(tmpdir(),'mcp_bootstrap m1 test '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const env={...process.env,HOME:root,CODEX_HOME:join(root,'.codex'),CLAUDE_CONFIG_DIR:join(root,'.claude'),MCP_BOOTSTRAP_HOME:join(root,'.mcp_bootstrap')};
  delete env.MCP_BOOTSTRAP_API_KEY;delete env.MCP_BOOTSTRAP_ENDPOINT;
  await mkdir(env.CODEX_HOME);await mkdir(env.CLAUDE_CONFIG_DIR);
  const commands={};
  if(!real) for(const host of ['claude','codex']) {
    const file=join(root,host);
    await writeFile(file,`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const host=${JSON.stringify(host)},a=process.argv.slice(2);
if(a[0]==='--version'){console.log('fixture-client');process.exit(0);}
const p=host==='codex'?path.join(process.env.CODEX_HOME,'config.toml'):path.join(process.env.CLAUDE_CONFIG_DIR,'.claude.json');
let d=fs.existsSync(p)?JSON.parse(fs.readFileSync(p,'utf8')):{unrelated:'keep me',mcpServers:{}};
if(a[1]==='list'){console.log(JSON.stringify(Object.entries(d.mcpServers||{}).map(([name,v])=>({name,transport:v,enabled:true}))));process.exit(0);}
if(a[1]==='remove'){delete d.mcpServers.mcp_bootstrap;}
if(a[1]==='add'){const i=a.indexOf('--');d.mcpServers??={};d.mcpServers.mcp_bootstrap={command:a[i+1],args:a.slice(i+2)};}
fs.writeFileSync(p,JSON.stringify(d));
if(process.env.MCP_BOOTSTRAP_TEST_FAIL===host)process.exit(9);
` ,{mode:0o755});commands[host]=file;
  }
  return {root,home:env.MCP_BOOTSTRAP_HOME,ctx:{env,cwd:root,...(!real?{commands}:{})}};
}
