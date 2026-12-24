// DashLamp standing listener, Windows build. Compiled on the person's own PC by the .NET Framework
// compiler (csc.exe, C# 5: no interpolation, no ?., no expression bodies). Protocol: ../PROTOCOL.md.
//
//   listener.exe <home>          hook JSON on stdin; exits 0 (nothing to do) or 2 (delivery on stderr)
//
// Idle cost: one wake-up a second, a File.Exists and nothing else. No threads, no regex, no JSON library.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

public static class DashLampListener
{
    [DllImport("kernel32.dll")] static extern int GetCurrentProcessId();
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long create, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool SetProcessWorkingSetSize(IntPtr h, IntPtr min, IntPtr max);

    const int MaxDelivery = 65536;
    const int FreshSeconds = 120;
    const int BeatSeconds = 30;

    static bool IdChar(char c)
    {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') || c == '-';
    }

    static bool ValidSession(string s)
    {
        if (s == null || s.Length < 1 || s.Length > 64) return false;
        for (int i = 0; i < s.Length; i++) if (!IdChar(s[i])) return false;
        return true;
    }

    static string ReadStdin()
    {
        try
        {
            Stream i = Console.OpenStandardInput();
            byte[] buf = new byte[MaxDelivery];
            int n = 0, r;
            while (n < buf.Length && (r = i.Read(buf, n, buf.Length - n)) > 0) n += r;
            return Encoding.UTF8.GetString(buf, 0, n);
        }
        catch { return ""; }
    }

    // "session_id" : "<id>" without a JSON library; the id is validated after.
    static string SessionOf(string json)
    {
        int k = json.IndexOf("\"session_id\"", StringComparison.Ordinal);
        if (k < 0) return null;
        int c = json.IndexOf(':', k);
        if (c < 0) return null;
        int a = json.IndexOf('"', c);
        if (a < 0) return null;
        int b = json.IndexOf('"', a + 1);
        if (b < 0) return null;
        return json.Substring(a + 1, b - a - 1);
    }

    static string Field(string json, string name)
    {
        int k = json.IndexOf("\"" + name + "\"", StringComparison.Ordinal);
        if (k < 0) return null;
        int c = json.IndexOf(':', k);
        if (c < 0) return null;
        int s = c + 1;
        while (s < json.Length && (json[s] == ' ' || json[s] == '"')) s++;
        int e = s;
        while (e < json.Length && json[e] != '"' && json[e] != ',' && json[e] != '}' && json[e] != ' ') e++;
        return json.Substring(s, e - s);
    }

    static bool AliveRegistration(string reg)
    {
        try
        {
            if (!File.Exists(reg)) return false;
            if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(reg)).TotalSeconds > FreshSeconds) return false;
            int pid = int.Parse(Field(File.ReadAllText(reg, Encoding.UTF8), "pid"));
            // 0x1000 = PROCESS_QUERY_LIMITED_INFORMATION; exit code 259 = still active.
            IntPtr h = OpenProcess(0x1000, false, pid);
            if (h == IntPtr.Zero) return false;
            uint code;
            bool ok = GetExitCodeProcess(h, out code) && code == 259;
            CloseHandle(h);
            return ok;
        }
        catch { return false; }
    }

    static string NewSlot()
    {
        byte[] b = new byte[16];
        using (RNGCryptoServiceProvider g = new RNGCryptoServiceProvider()) g.GetBytes(b);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < b.Length; i++) sb.Append(b[i].ToString("x2"));
        return sb.ToString();
    }

    static void WriteRegistration(string reg, int pid, string start, string slot)
    {
        long now = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
        string tmp = reg + ".tmp" + pid;
        File.WriteAllText(tmp, "{\"pid\":" + pid + ",\"start\":\"" + start + "\",\"slot\":\"" + slot + "\",\"at\":" + now + "}", new UTF8Encoding(false));
        if (File.Exists(reg)) File.Delete(reg);
        File.Move(tmp, reg);
    }

    public static int Main(string[] args)
    {
        try { return Run(args); }
        catch { return 0; }
    }

    // A run with nobody at it (claude -p and the like): waiting here would stop it from finishing.
    static bool Unattended()
    {
        string attended = Environment.GetEnvironmentVariable("CLAUDE_CODE_SESSION_ATTENDED");
        if (!string.IsNullOrEmpty(attended)) return attended == "0";
        string entry = Environment.GetEnvironmentVariable("CLAUDE_CODE_ENTRYPOINT");
        return entry != null && entry.StartsWith("sdk-", StringComparison.Ordinal);
    }

    static int Run(string[] args)
    {
        if (Unattended()) return 0;
        if (args.Length < 1 || !Directory.Exists(args[0])) return 0;
        string home = args[0];
        string sid = SessionOf(ReadStdin());
        if (!ValidSession(sid)) return 0;

        string dir = Path.Combine(home, "listeners");
        string reg = Path.Combine(dir, sid + ".json");
        string box = Path.Combine(Path.Combine(home, "inbox"), sid);
        Directory.CreateDirectory(dir);
        Directory.CreateDirectory(box);

        int pid = GetCurrentProcessId();
        if (AliveRegistration(reg) && Field(File.ReadAllText(reg, Encoding.UTF8), "pid") != pid.ToString()) return 0;

        string slot = NewSlot();
        long created, x1, x2, x3;
        GetProcessTimes(GetCurrentProcess(), out created, out x1, out x2, out x3);
        string start = created.ToString();
        // Hand back the memory start-up needed; the loop below touches very little.
        SetProcessWorkingSetSize(GetCurrentProcess(), (IntPtr)(-1), (IntPtr)(-1));
        WriteRegistration(reg, pid, start, slot);
        string delivery = Path.Combine(box, slot + ".txt");
        DateTime lastBeat = DateTime.UtcNow;

        while (true)
        {
            Thread.Sleep(1000);
            if (!Directory.Exists(home)) return 0;
            if (File.Exists(delivery))
            {
                byte[] text;
                using (FileStream f = new FileStream(delivery, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    byte[] buf = new byte[MaxDelivery];
                    int n = 0, r;
                    while (n < buf.Length && (r = f.Read(buf, n, buf.Length - n)) > 0) n += r;
                    text = new byte[n];
                    Array.Copy(buf, text, n);
                }
                try { File.Delete(delivery); } catch { }
                try { if (File.Exists(reg) && Field(File.ReadAllText(reg, Encoding.UTF8), "slot") == slot) File.Delete(reg); } catch { }
                Stream err = Console.OpenStandardError();
                err.Write(text, 0, text.Length);
                err.Flush();
                return 2;
            }
            if (!File.Exists(reg))
            {
                WriteRegistration(reg, pid, start, slot);
                lastBeat = DateTime.UtcNow;
            }
            else
            {
                string now = null;
                try { now = Field(File.ReadAllText(reg, Encoding.UTF8), "slot"); } catch { }
                if (now != null && now != slot) return 0; // another listener took the session
                if ((DateTime.UtcNow - lastBeat).TotalSeconds >= BeatSeconds)
                {
                    try { File.SetLastWriteTimeUtc(reg, DateTime.UtcNow); } catch { }
                    lastBeat = DateTime.UtcNow;
                    SetProcessWorkingSetSize(GetCurrentProcess(), (IntPtr)(-1), (IntPtr)(-1));
                }
            }
        }
    }
}
