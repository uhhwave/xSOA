import { spawn, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFile, readFile, unlink, mkdir } from 'node:fs/promises';
import { detect } from './detect.mjs';
import { waitForCDP } from './cdp.mjs';

const PID_FILE = join(process.cwd(), 'benchmarks', '.spotify-pid');

function splitFlags(value) {
  return (value || '').split('|').map((f) => f.trim()).filter(Boolean);
}

export async function launch({ port = 8088, isolated = true, extraFlags = [] } = {}) {
  const info = await detect();
  const exe = join(info.spotify.path, 'Spotify.exe');
  const flags = [
    ...splitFlags(info.spicetify.launchFlags).filter((f) => !/^--remote-(debugging-port|allow-origins)=/.test(f)),
    `--remote-debugging-port=${port}`,
    `--remote-allow-origins=http://localhost:${port}`,
    ...(isolated ? ['--mu=xsoa-bench'] : []),
    ...extraFlags,
  ];
  const child = spawn(exe, flags, { detached: true, stdio: 'ignore' });
  child.unref();
  await waitForCDP(port, 25000);
  await mkdir(join(process.cwd(), 'benchmarks'), { recursive: true });
  await writeFile(PID_FILE, String(child.pid));
  return { pid: child.pid, flags, exe, isolated };
}

export async function stop() {
  let pid;
  try {
    pid = (await readFile(PID_FILE, 'utf8')).trim();
  } catch {
    return { stopped: false, reason: 'no pid file' };
  }
  try {
    execFileSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' });
    await unlink(PID_FILE);
    return { stopped: true, pid };
  } catch (err) {
    return { stopped: false, pid, reason: String(err) };
  }
}
