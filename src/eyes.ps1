# v0.116.0: looks at one window for the hub (see eyes.mjs). Talks over stdin/stdout, one line each way.
# It never opens the clipboard: it only notices that a picture arrived there and which window was in front.
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Collections.Generic; using System.Drawing; using System.Drawing.Drawing2D; using System.Drawing.Imaging;
using System.IO; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class HubEyes {
  delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint f);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, uint f, StringBuilder s, ref uint n);

  static string PathOf(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid); if (p == IntPtr.Zero) return "";
    try { uint n = 1024; var s = new StringBuilder(1024); return QueryFullProcessImageName(p, 0, s, ref n) ? s.ToString() : ""; } finally { CloseHandle(p); }
  }
  static string List() {
    var rows = new List<string>(); IntPtr front = GetForegroundWindow();
    EnumWindows((h, l) => {
      int cloaked; if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      var t = new StringBuilder(300); GetWindowText(h, t, 300); if (t.Length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      RECT r; GetClientRect(h, out r); bool min = IsIconic(h);
      if (!min && (r.R < 320 || r.B < 200)) return true;
      rows.Add(string.Join("\u001f", new[] { h.ToInt64().ToString(), PathOf(pid), t.ToString(), h == front ? "1" : "0", min ? "1" : "0" }));
      return true;
    }, IntPtr.Zero);
    return Convert.ToBase64String(Encoding.UTF8.GetBytes(string.Join("\u001e", rows.ToArray())));
  }
  // One flat colour = the game does not hand its picture to other programs.
  static bool Blank(Bitmap b) {
    int lo = 999, hi = -1;
    for (int y = 0; y < 40; y++) for (int x = 0; x < 40; x++) { Color c = b.GetPixel(x * (b.Width - 1) / 39, y * (b.Height - 1) / 39); int v = c.R + c.G + c.B; if (v < lo) lo = v; if (v > hi) hi = v; }
    return hi - lo < 12;
  }
  static string Jpeg(Image src, int side, int max) {
    ImageCodecInfo jpg = null; foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpg = c;
    for (long q = 82; ; q -= 12) {
      double k = Math.Min(1.0, (double)side / Math.Max(src.Width, src.Height));
      using (var b = new Bitmap(Math.Max(1, (int)(src.Width * k)), Math.Max(1, (int)(src.Height * k)), PixelFormat.Format24bppRgb)) {
        using (var g = Graphics.FromImage(b)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(src, 0, 0, b.Width, b.Height); }
        using (var m = new MemoryStream()) using (var p = new EncoderParameters(1)) {
          p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, q); b.Save(m, jpg, p);
          string s = Convert.ToBase64String(m.ToArray());
          if (s.Length <= max) return s;
          if (q < 40) { side = side * 3 / 4; q = 82; }
        }
      }
    }
  }
  static string Shot(IntPtr h, int side, int max) {
    if (!IsWindow(h)) return "error\tgone";
    if (IsIconic(h)) return "error\tminimized";
    RECT r; GetClientRect(h, out r); if (r.R < 100 || r.B < 100) return "error\tminimized";
    using (var b = new Bitmap(r.R, r.B, PixelFormat.Format24bppRgb)) {
      bool ok; using (var g = Graphics.FromImage(b)) { IntPtr dc = g.GetHdc(); try { ok = PrintWindow(h, dc, 3); } finally { g.ReleaseHdc(dc); } }
      if (!ok || Blank(b)) {
        // The screen itself only while the game is in front, so no other window gets into the picture.
        if (GetForegroundWindow() != h) return "error\tblank";
        var p = new POINT(); ClientToScreen(h, ref p);
        using (var g = Graphics.FromImage(b)) g.CopyFromScreen(p.X, p.Y, 0, 0, b.Size);
        if (GetForegroundWindow() != h || Blank(b)) return "error\tblank";
      }
      return "ok\t" + Jpeg(b, side, max);
    }
  }
  static string Answer(string[] a) {
    try {
      if (a[1] == "list") return "ok\t" + List();
      if (a[1] == "shot") return Shot(new IntPtr(long.Parse(a[2])), int.Parse(a[3]), int.Parse(a[4]));
      if (a[1] == "file") using (var f = new MemoryStream(File.ReadAllBytes(Encoding.UTF8.GetString(Convert.FromBase64String(a[2]))))) using (var i = Image.FromStream(f)) return "ok\t" + Jpeg(i, int.Parse(a[3]), int.Parse(a[4]));
      return "error\tunknown";
    } catch (Exception e) { return "error\t" + e.GetType().Name; }
  }
  public static void Run() {
    SetProcessDPIAware();
    var asked = new Queue<string>(); bool over = false;
    var input = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII); var output = new StreamWriter(Console.OpenStandardOutput(), Encoding.ASCII); output.AutoFlush = true;
    var t = new Thread(() => { string s; while ((s = input.ReadLine()) != null) lock (asked) asked.Enqueue(s); over = true; }); t.IsBackground = true; t.Start();
    uint clip = GetClipboardSequenceNumber(); long first = 0; int due = 0;
    output.WriteLine("0\tready");
    while (!over) {
      string s = null; lock (asked) if (asked.Count > 0) s = asked.Dequeue();
      if (s != null) { var a = s.Split('\t'); output.WriteLine(a[0] + "\t" + Answer(a)); continue; }
      uint n = GetClipboardSequenceNumber();
      if (n != clip) { clip = n; if (IsClipboardFormatAvailable(8) || IsClipboardFormatAvailable(2)) { if (due == 0) first = GetForegroundWindow().ToInt64(); due = 9; } }
      else if (due > 0 && --due == 0) output.WriteLine("0\tclip\t" + first + "\t" + GetForegroundWindow().ToInt64());
      Thread.Sleep(100);
    }
  }
}
'@
[HubEyes]::Run()
