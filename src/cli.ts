#!/usr/bin/env node
import {resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {homePath, readSettings, type Host} from './storage.js';
import {SetupError} from './connection.js';
import {initialize, doctor} from './setup.js';
import {serve} from './server.js';
const help=`MCP Bootstrap: native client registration and connection diagnostics

  mcp_bootstrap init [--client claude|codex|both] --endpoint https://your-backend/api/mcp
  mcp_bootstrap doctor

Provide MCP_BOOTSTRAP_API_KEY in the environment or paste it into the hidden prompt.
MCP_BOOTSTRAP_ENDPOINT and MCP_BOOTSTRAP_HOME are optional environment overrides.
No API keys are accepted in command arguments. Node 22.14+ and a client are required.
`;
async function promptKey():Promise<string>{
  if(!process.stdin.isTTY || !process.stdout.isTTY)throw new SetupError('Set MCP_BOOTSTRAP_API_KEY for non-interactive setup.');
  process.stderr.write('MCP Bootstrap API key (hidden): ');const wasRaw=process.stdin.isRaw;
  process.stdin.setRawMode(true);process.stdin.resume();let value='';
  return new Promise((resolve,reject)=>{
    const done=(error?:Error)=>{process.stdin.off('data',onData);process.stdin.setRawMode(!!wasRaw);process.stdin.pause();process.stderr.write('\n');error?reject(error):resolve(value);};
    const onData=(data:Buffer)=>{for(const char of data.toString('utf8')){
      if(char==='\u0003'){done(new SetupError('Setup cancelled.'));return;}
      if(char==='\r'||char==='\n'){done();return;}
      if(char==='\u007f'||char==='\b')value=value.slice(0,-1);
      else if(/[A-Za-z0-9_-]/.test(char)&&value.length<513)value+=char;
    }};process.stdin.on('data',onData);
  });
}
export async function main(args=process.argv.slice(2)) {
  const command=args.shift();if(!command||command==='--help'||command==='help'){process.stdout.write(help);return;}
  if(!['init','doctor','serve'].includes(command))throw new SetupError('Unknown command. Run mcp_bootstrap --help.');
  const opts:Record<string,string>={};
  while(args.length){const option=args.shift()!;
    if(!['--client','--endpoint','--home'].includes(option)||opts[option]!==undefined||!args[0]||args[0].startsWith('--'))throw new SetupError('Invalid option. Run mcp_bootstrap --help.');
    opts[option]=args.shift()!;
  }
  if(command!=='init'&&(opts['--client']||opts['--endpoint']))throw new SetupError('Client and endpoint options are only valid for init.');
  const home=opts['--home']?resolve(opts['--home']):homePath();
  if(command==='serve'){await serve(home);return;}
  const ctx={env:{...process.env},cwd:process.cwd()};
  delete ctx.env.MCP_BOOTSTRAP_API_KEY;
  if(command==='doctor'){await doctor(home,ctx);process.stdout.write('Connection verified: local MCP, client registration and authenticated backend. Only connection diagnostics are exposed; remote tools are not proxied.\n');return;}
  let hosts:Host[]|undefined;
  const selected=opts['--client'];if(selected){if(!['claude','codex','both'].includes(selected))throw new SetupError('Client must be claude, codex or both.');hosts=selected==='both'?['claude','codex']:[selected as Host];}
  const endpoint=opts['--endpoint']||process.env.MCP_BOOTSTRAP_ENDPOINT;
  const previous=await readSettings(home);
  const key=process.env.MCP_BOOTSTRAP_API_KEY || (previous&&(!endpoint||endpoint===previous.endpoint)?undefined:await promptKey());
  const result=await initialize({home,endpoint,apiKey:key,hosts,ctx});
  process.stdout.write(`Installed and connection verified for ${result.hosts.join(' and ')}. Restart an existing client session to load MCP Bootstrap.\nOnly connection diagnostics are exposed; remote tools are not proxied.\n`);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href)main().catch(error=>{
  process.stderr.write(`${error instanceof SetupError?error.message:'MCP Bootstrap setup failed. Check local file permissions and client installation.'}\n`);process.exitCode=1;
});
