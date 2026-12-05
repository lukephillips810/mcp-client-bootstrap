import {constants, promises as fs} from 'node:fs';
import {join, resolve, dirname} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID, createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {SetupError, endpointUrl, validKey, VERSION} from './connection.js';
export type Host = 'claude' | 'codex';
export interface Settings {version: 1; endpoint: string; apiKey: string; runtime: string; hosts: Host[]}
export const homePath = (env: NodeJS.ProcessEnv = process.env) => resolve(env.MCP_BOOTSTRAP_HOME || join(homedir(), '.mcp_bootstrap'));
export async function privateDir(path: string) {
  await fs.mkdir(path, {recursive: true, mode: 0o700});
  const st = await fs.lstat(path);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new SetupError('MCP Bootstrap storage must be a real directory, not a symlink.');
  await fs.chmod(path, 0o700);
}
export async function readPrivate(path: string): Promise<string | undefined> {
  try {
    const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 64_000 || (process.platform !== 'win32' && (stat.mode & 0o077)))
        throw new SetupError('MCP Bootstrap settings must be a private regular file (chmod 600).');
      return await handle.readFile('utf8');
    } finally { await handle.close(); }
  } catch (error: any) { if (error.code === 'ENOENT') return undefined; if (error instanceof SetupError) throw error;
    throw new SetupError('Cannot safely read MCP Bootstrap settings. Check ownership and symlinks.'); }
}
export async function savePrivate(path: string, content: string) {
  // Reject existing symlinks; rename also prevents following a raced final symlink.
  try { if (!(await fs.lstat(path)).isFile()) throw new SetupError('Refusing to replace non-file MCP Bootstrap settings.'); }
  catch(error: any) { if (error.code !== 'ENOENT') throw error; }
  const tmp = `${path}.${randomUUID()}.tmp`;
  try { await fs.writeFile(tmp, content, {mode: 0o600, flag: 'wx'}); await fs.rename(tmp, path); }
  finally { await fs.unlink(tmp).catch(() => {}); }
}
export async function readSettings(home: string): Promise<Settings | undefined> {
  const raw = await readPrivate(join(home, 'settings.json')); if (raw === undefined) return;
  try {
    const s = JSON.parse(raw);
    if (s.version !== 1 || typeof s.runtime !== 'string' || !Array.isArray(s.hosts) ||
      !s.hosts.every((h: unknown) => h === 'claude' || h === 'codex')) throw new Error();
    endpointUrl(s.endpoint); validKey(s.apiKey); return s;
  } catch { throw new SetupError('MCP Bootstrap settings are invalid. Run init again with --endpoint and MCP_BOOTSTRAP_API_KEY.'); }
}
export async function installRuntime(home: string): Promise<string> {
  const source = dirname(fileURLToPath(import.meta.url));
  const files = (await fs.readdir(source)).filter(name => name.endsWith('.js')).sort();
  const contents = await Promise.all(files.map(async name => ({name, data: await fs.readFile(join(source,name))})));
  const hash = createHash('sha256'); for (const file of contents) hash.update(file.name).update(file.data);
  const target = join(home, 'runtime', `${VERSION}-${hash.digest('hex').slice(0,16)}`);
  await privateDir(target);
  for (const file of contents) {
    const path = join(target,file.name);
    try { await fs.writeFile(path, file.data, {flag:'wx', mode:0o600}); }
    catch(error: any) { if (error.code !== 'EEXIST') throw error;
      if (!(await fs.lstat(path)).isFile() || !(await fs.readFile(path)).equals(file.data)) throw new SetupError('Installed runtime differs from this package. Refusing to overwrite it.'); }
  }
  await savePrivate(join(target,'package.json'), '{"type":"module"}\n');
  return join(target,'cli.js');
}
