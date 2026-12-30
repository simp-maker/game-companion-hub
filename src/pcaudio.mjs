import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PS_PLAYER = String.raw`
$ErrorActionPreference = 'Stop'
try { [Console]::InputEncoding = [Text.Encoding]::UTF8 } catch {}
$engine = 'none'
$wmp = $null; $mp = $null
try {
  Add-Type -Namespace CompanionHub -Name Mci -MemberDefinition '[DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern int mciSendString(string cmd, System.Text.StringBuilder ret, int len, IntPtr cb); [DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern bool mciGetErrorString(int err, System.Text.StringBuilder buf, int len);'
  $engine = 'mci'
} catch { $engine = 'none' }
function Mci([string]$cmd) {
  $r = [CompanionHub.Mci]::mciSendString($cmd, $null, 0, [IntPtr]::Zero)
  if ($r -ne 0) { $sb = New-Object System.Text.StringBuilder 256; [void][CompanionHub.Mci]::mciGetErrorString($r, $sb, 256); throw ("mci " + $r + " " + $sb.ToString()) }
}
function PlayWmp($file, $vol) {
  if ($script:wmp -eq $null) { $script:wmp = New-Object -ComObject WMPlayer.OCX; $script:wmp.settings.autoStart = $false }
  $wmp = $script:wmp
  $wmp.settings.mute = $false
  $wmp.settings.volume = $vol
  $wmp.URL = [string]$file
  $wmp.controls.play()
  $t = 0
  Start-Sleep -Milliseconds 150
  $wmp.settings.volume = $vol
  while ($t -lt 1200) {
    $s = $wmp.playState
    if ($s -eq 1 -or $s -eq 8 -or $s -eq 10 -or $s -eq 0) { if ($t -gt 3) { break } }
    Start-Sleep -Milliseconds 100; $t++
  }
  $wmp.controls.stop()
}
function PlayWpf($file, $vol) {
  if ($script:mp -eq $null) { Add-Type -AssemblyName PresentationCore; $script:mp = New-Object System.Windows.Media.MediaPlayer }
  $mp = $script:mp
  $mp.Open([Uri]([string]$file)); $mp.Volume = $vol / 100.0; $mp.Play()
  $t = 0
  Start-Sleep -Milliseconds 300
  while ($t -lt 1200) {
    if ($mp.NaturalDuration.HasTimeSpan -and $mp.Position -ge $mp.NaturalDuration.TimeSpan) { break }
    Start-Sleep -Milliseconds 100; $t++
  }
  $mp.Stop(); $mp.Close()
}
if ($engine -eq 'none') {
  try { $wmp = New-Object -ComObject WMPlayer.OCX; $wmp.settings.autoStart = $false; $engine = 'wmp' } catch {
    try { Add-Type -AssemblyName PresentationCore; $mp = New-Object System.Windows.Media.MediaPlayer; $engine = 'wpf' } catch { $engine = 'none' }
  }
}
[Console]::Out.WriteLine("READY $engine"); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  if ($line.Trim() -eq '') { continue }
  $o = $null
  try { $o = $line | ConvertFrom-Json } catch { continue }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $used = $engine
  try {
    $vol = [Math]::Max(0, [Math]::Min(100, [int]$o.vol))
    $file = [string]$o.file
    if ($engine -eq 'mci') {
      try {
        try { Mci 'close hubclip' } catch {}
        Mci ('open "' + $file + '" type mpegvideo alias hubclip')
        try { Mci ('setaudio hubclip volume to ' + [int]($vol * 10)) } catch {}
        Mci 'play hubclip wait'
        Mci 'close hubclip'
      } catch {
        try { Mci 'close hubclip' } catch {}
        $used = 'wmp'
        PlayWmp $file $vol
      }
    } elseif ($engine -eq 'wmp') { PlayWmp $file $vol }
    elseif ($engine -eq 'wpf') { PlayWpf $file $vol }
    else { throw 'no audio player on this PC' }
    [Console]::Out.WriteLine("DONE $($o.id) $($sw.ElapsedMilliseconds) $used")
  } catch { [Console]::Out.WriteLine("ERR $($o.id) $($_.Exception.Message)") }
  [Console]::Out.Flush()
}
`;

export class PcAudio {
  /** spawnFn(cmd, args, opts) is node's spawn (tests pass a fake). */
  constructor({ log = () => {}, spawnFn = spawn, platform = process.platform, dir = os.tmpdir() } = {}) {
    this.log = log; this.spawnFn = spawnFn; this.platform = platform; this.dir = dir;
    this.proc = null; this.queue = []; this.busy = null; this.seq = 0; this.engine = ""; this.failures = 0; this.lastError = ""; this.plays = 0; this.lastPlay = null;
  }
  get supported() { return this.platform === "win32"; }
  start() {
    if (this.proc || !this.supported) return this.proc;
    try {
      // the script is a file (stdin stays free for the play requests); BOM so Windows PowerShell 5 reads it as UTF-8
      const script = path.join(this.dir, "companion-hub-player.ps1");
      fs.writeFileSync(script, "\ufeff" + PS_PLAYER.replace(/\r?\n/g, "\r\n"), "utf8");
      const p = this.spawnFn("powershell.exe", ["-NoProfile", "-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.proc = p;
      let buf = "";
      p.stdout.setEncoding?.("utf8");
      p.stdout.on("data", (d) => {
        buf += String(d);
        let i;
        while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); this.onLine(line); }
      });
      p.stderr?.on?.("data", (d) => { const t = String(d).trim(); if (t) this.lastError = t.slice(0, 300); });
      p.on("exit", (code) => {
        this.log(`PC speaker player stopped (code ${code})${this.lastError ? `: ${this.lastError}` : ""}`);
        this.proc = null; this.engine = "";
        if (this.busy) { this.busy = null; this.failures++; }
        if (this.queue.length && this.failures < 3) setTimeout(() => this.next(), 500);
      });
      p.on("error", (e) => { this.lastError = e.message; this.log(`PC speaker player could not start: ${e.message}`); });
    } catch (e) { this.lastError = e.message; this.proc = null; }
    return this.proc;
  }
  onLine(line) {
    if (/^READY\b/.test(line)) { this.engine = line.split(/\s+/)[1] || ""; this.log(`PC speaker player ready (${this.engine})`); return; }
    const m = /^(DONE|ERR)\s+(\d+)\s*(.*)$/.exec(line);
    if (!m) return;
    if (this.busy && String(this.busy.id) === m[2]) {
      if (m[1] === "ERR") { this.failures++; this.lastError = m[3]; this.log(`PC speaker: ${this.busy.file} not played (${m[3]})`); }
      else {
        this.failures = 0;
        // v0.57.1: how long it played and with what - a file that "ends" in a blink was not heard
        const [ms, eng] = m[3].split(/\s+/); this.lastPlay = { file: path.basename(this.busy.file), ms: Number(ms) || 0, engine: eng || this.engine, vol: this.busy.vol };
        if (this.plays++ < 3 || this.lastPlay.ms < 400) this.log(`PC speaker: played ${this.lastPlay.file} in ${this.lastPlay.ms} ms (${this.lastPlay.engine}, volume ${this.busy.vol}%)${this.lastPlay.ms < 400 ? " - too short, probably not heard" : ""}`);
      }
      this.busy = null;
      this.next();
    }
  }
  /** Queue a file (absolute path) at volume 0-100. */
  play(file, vol = 100) {
    if (!this.supported || !file || !fs.existsSync(file)) return false;
    this.queue.push({ id: ++this.seq, file, vol: Math.max(0, Math.min(100, Math.round(Number(vol) || 0))) });
    if (this.queue.length > 30) this.queue.splice(0, this.queue.length - 30);
    this.next();
    return true;
  }
  next() {
    if (this.busy || !this.queue.length) return;
    if (!this.start()) return;
    this.busy = this.queue.shift();
    this.busy.at = Date.now();
    try { this.proc.stdin.write(JSON.stringify({ id: this.busy.id, file: this.busy.file, vol: this.busy.vol }) + "\r\n"); }
    catch (e) { this.busy = null; this.lastError = e.message; }
  }
  /** Stop: drop the queue and the current file (the player process is restarted on the next play). */
  stop() {
    this.queue.length = 0;
    if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; }
    this.busy = null;
  }
  status() { return { supported: this.supported, running: Boolean(this.proc), engine: this.engine, queued: this.queue.length + (this.busy ? 1 : 0), lastError: this.lastError, lastPlay: this.lastPlay }; }
}

/** v0.57.0: a short two-note chime (16-bit mono WAV, ~0.9 s) for "PC 스피커 시험" when no voice line exists yet.
 * Made here, so nothing has to be downloaded. */
export function testChimeWav() {
  const rate = 22050, notes = [[880, 0, 0.45], [1318.5, 0.22, 0.68]];
  const n = Math.round(rate * 0.95), pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate; let v = 0;
    for (const [f, start, len] of notes) {
      const u = t - start; if (u < 0 || u > len) continue;
      const env = Math.min(1, u / 0.008) * Math.exp(-u * 5.5);
      v += env * (Math.sin(2 * Math.PI * f * u) + 0.25 * Math.sin(4 * Math.PI * f * u));
    }
    pcm[i] = Math.max(-1, Math.min(1, v * 0.42)) * 32767;
  }
  const data = Buffer.from(pcm.buffer), h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
