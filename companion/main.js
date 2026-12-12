const { app, BrowserWindow, screen } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const PORT = Number(process.env.ROLAUNCHER_PORT) || 47219;
const IS_WIN = process.platform === 'win32';
const GRID = { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3], 12: [4, 3] };

if (!app.requestSingleInstanceLock()) app.quit();

const dataDir = () => app.getPath('userData');
const profilesRoot = () => path.join(dataDir(), 'profiles');

function getToken() {
  const f = path.join(dataDir(), 'config.json');
  try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (c.token) return c.token; } catch {}
  const token = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ token }));
  return token;
}

function findBrowser() {
  const e = process.env;
  const list = [
    e['ProgramFiles'] + '\\Google\\Chrome\\Application\\chrome.exe',
    e['ProgramFiles(x86)'] + '\\Google\\Chrome\\Application\\chrome.exe',
    e['LocalAppData'] + '\\Google\\Chrome\\Application\\chrome.exe',
    e['ProgramFiles(x86)'] + '\\Microsoft\\Edge\\Application\\msedge.exe',
    e['ProgramFiles'] + '\\Microsoft\\Edge\\Application\\msedge.exe',
    e['ProgramFiles'] + '\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
  ];
  return list.find((p) => p && fs.existsSync(p)) || null;
}

/* PowerShell helper: lists / tiles Roblox windows and the browser windows opened by this app. */
const PS = `
param([string]$Mode,[int]$AreaX,[int]$AreaY,[int]$AreaW,[int]$AreaH,[int]$Cols,[int]$Rows,[string]$Root)
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public class WinApi {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  public static List<IntPtr> Top() {
    var l = new List<IntPtr>();
    EnumWindows((h, x) => { if (IsWindowVisible(h) && GetWindowTextLength(h) > 0 && GetWindow(h, 4) == IntPtr.Zero) l.Add(h); return true; }, IntPtr.Zero);
    return l;
  }
}
"@
[WinApi]::SetProcessDPIAware() | Out-Null
$pids = @{}
Get-Process -Name RobloxPlayerBeta -ErrorAction SilentlyContinue | ForEach-Object { $pids[[uint32]$_.Id] = 1 }
if ($Root) {
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'" | Where-Object { $_.CommandLine -like "*$Root*" } | ForEach-Object { $pids[[uint32]$_.ProcessId] = 1 }
}
$wins = @()
foreach ($hwnd in [WinApi]::Top()) { [uint32]$p = 0; [WinApi]::GetWindowThreadProcessId($hwnd, [ref]$p) | Out-Null; if ($pids.ContainsKey($p)) { $wins += $hwnd } }
if ($Mode -eq 'list') { Write-Output $wins.Count; exit }
$n = [Math]::Min($wins.Count, $Cols * $Rows)
$cw = [Math]::Floor($AreaW / $Cols); $ch = [Math]::Floor($AreaH / $Rows)
for ($i = 0; $i -lt $n; $i++) {
  $c = $i % $Cols; $r = [Math]::Floor($i / $Cols)
  $ww = if ($c -eq $Cols - 1) { $AreaW - $c * $cw } else { $cw }
  $hh = if ($r -eq $Rows - 1) { $AreaH - $r * $ch } else { $ch }
  [WinApi]::ShowWindow($wins[$i], 9) | Out-Null
  [WinApi]::SetWindowPos($wins[$i], [IntPtr]::Zero, $AreaX + $c * $cw, $AreaY + $r * $ch, $ww, $hh, 0x0044) | Out-Null
}
Write-Output $n
`;
let psFile;
function runPS(args) {
  return new Promise((resolve, reject) => {
    if (!IS_WIN) return reject(new Error('Window control is only available on Windows.'));
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile, ...args], { timeout: 15000, windowsHide: true }, (err, out) => {
      if (err) return reject(new Error('Window helper failed.'));
      resolve(parseInt(String(out).trim().split(/\s+/).pop(), 10) || 0);
    });
  });
}
const countWindows = () => runPS(['-Mode', 'list', '-Root', profilesRoot()]);
function arrange(count) {
  const [cols, rows] = GRID[count];
  const d = screen.getPrimaryDisplay(), f = d.scaleFactor, wa = d.workArea; // physical pixels
  return runPS(['-Mode', 'arrange', '-AreaX', Math.round(wa.x * f), '-AreaY', Math.round(wa.y * f), '-AreaW', Math.round(wa.width * f), '-AreaH', Math.round(wa.height * f), '-Cols', cols, '-Rows', rows, '-Root', profilesRoot()].map(String));
}

function openProfile(profileId, url) {
  const exe = findBrowser();
  if (!exe) throw new Error('No Chrome, Edge or Brave found.');
  const dir = path.join(profilesRoot(), profileId);
  fs.mkdirSync(dir, { recursive: true });
  spawn(exe, [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--new-window', url], { detached: true, stdio: 'ignore' }).unref();
}

/* local API (127.0.0.1 only, token required) */
let TOKEN;
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); }
const server = http.createServer(async (req, res) => {
  const cors = {
    'Access-Control-Allow-Origin': req.headers.origin || '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-RoLauncher-Token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Private-Network': 'true',
    Vary: 'Origin',
  };
  if (req.url === '/ui') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(uiHtml()); }
  Object.entries(cors).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const given = Buffer.from(String(req.headers['x-rolauncher-token'] || ''));
  const real = Buffer.from(TOKEN);
  if (given.length !== real.length || !crypto.timingSafeEqual(given, real)) return send(res, 401, { error: 'Wrong pairing token.' });

  try {
    if (req.method === 'GET' && req.url === '/status') {
      let windows = 0; try { windows = await countWindows(); } catch {}
      return send(res, 200, { ok: true, platform: process.platform, browser: findBrowser(), windows });
    }
    if (req.method === 'POST') {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) return send(res, 413, { error: 'Too large' }); }
      const body = JSON.parse(raw || '{}');
      if (req.url === '/profile/open') {
        if (!/^[a-zA-Z0-9-]{8,64}$/.test(body.profileId || '')) return send(res, 400, { error: 'Bad profile id.' });
        if (!/^https:\/\/www\.roblox\.com\//.test(body.url || '')) return send(res, 400, { error: 'Only roblox.com pages can be opened.' });
        openProfile(body.profileId, body.url);
        return send(res, 200, { ok: true });
      }
      if (req.url === '/arrange') {
        if (!GRID[body.count]) return send(res, 400, { error: 'Unsupported layout.' });
        return send(res, 200, { arranged: await arrange(body.count) });
      }
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) { send(res, 500, { error: e.message }); }
});

function uiHtml() {
  return `<!doctype html><meta charset=utf-8><title>RoLauncher Companion</title>
<style>body{font-family:Segoe UI,sans-serif;background:#070b16;color:#fff;margin:0;padding:24px}h1{font-size:20px;margin:0 0 4px}
p{color:#9aa6bf}code{display:block;word-break:break-all;background:#111a30;border:1px solid #22304f;border-radius:10px;padding:12px;margin:10px 0;color:#fff}
button{background:#e11d2e;color:#fff;border:0;border-radius:10px;padding:10px 16px;font:inherit;cursor:pointer}</style>
<h1>RoLauncher Companion is running</h1><p>Copy this token into RoLauncher, Settings, Pairing token.</p>
<code id=t>${TOKEN}</code><button onclick="navigator.clipboard.writeText(t.textContent);this.textContent='Copied'">Copy token</button>
<p>Port ${PORT}. Only this computer can reach the companion. Keep this window open (minimize it) while you use RoLauncher.</p>`;
}

app.whenReady().then(() => {
  TOKEN = getToken();
  psFile = path.join(dataDir(), 'window-helper.ps1');
  fs.writeFileSync(psFile, PS);
  server.on('error', () => app.quit());
  server.listen(PORT, '127.0.0.1', () => {
    const win = new BrowserWindow({ width: 520, height: 340, title: 'RoLauncher Companion', autoHideMenuBar: true, backgroundColor: '#070b16' });
    win.loadURL(`http://127.0.0.1:${PORT}/ui`);
  });
});
app.on('window-all-closed', () => app.quit());
