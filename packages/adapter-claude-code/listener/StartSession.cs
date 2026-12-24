// Opens one Claude Code session for a start that DashLamp has already checked, or shows the
// notification that says so. Compiled on this PC by the compiler that ships with Windows.
//
// Everything arrives on standard input, fields separated by a zero byte, so no shell and no
// quoting is involved on the way in:
//   start  <application>  <command line>  <folder>  <window title>   prints "pid N started T" or "error N"
//   end    <pid>  <T>   ends the process that has this pid AND started at T, and its children:
//                       asks its window to close, forces after 5 seconds. Prints "ended",
//                       "gone" (not that process any more; nothing is touched) or "failed".
//   notify <title>  <message>
//
// The session gets a new console of its own, shown minimized and not activated, and inherits the
// environment this program was given.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class StartSession
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb;
        public string lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string app, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes,
        bool inheritHandles, uint flags, IntPtr environment, string currentDirectory, ref STARTUPINFO startupInfo, out PROCESS_INFORMATION information);

    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    const uint CREATE_NEW_CONSOLE = 0x00000010;
    const int STARTF_USESHOWWINDOW = 0x00000001;
    const short SW_SHOWMINNOACTIVE = 7;

    static int Main()
    {
        var bytes = new MemoryStream();
        using (var input = Console.OpenStandardInput()) input.CopyTo(bytes);
        var f = new UTF8Encoding(false).GetString(bytes.ToArray()).Split('\0');
        if (f.Length == 5 && f[0] == "start") return Start(f[1], f[2], f[3], f[4]);
        if (f.Length == 3 && f[0] == "notify") return Notify(f[1], f[2]);
        uint id;
        long at;
        if (f.Length == 3 && f[0] == "end" && uint.TryParse(f[1], out id) && long.TryParse(f[2], out at)) return End(id, at);
        return 2;
    }

    static int Start(string application, string commandLine, string folder, string title)
    {
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.lpTitle = title;
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_SHOWMINNOACTIVE;
        PROCESS_INFORMATION pi;
        if (!CreateProcessW(application, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false,
                CREATE_NEW_CONSOLE, IntPtr.Zero, folder, ref si, out pi))
        {
            Console.Out.Write("error " + Marshal.GetLastWin32Error());
            return 1;
        }
        Console.Out.Write("pid " + pi.dwProcessId + " started " + StartedAt(pi.hProcess));
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return 0;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll")] static extern bool AttachConsole(uint processId);
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList(uint[] processes, uint count);
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    // PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE
    const uint ACCESS = 0x0001 | 0x1000 | 0x00100000;
    const uint WAIT_OBJECT_0 = 0;
    const uint WM_CLOSE = 0x0010;

    static long StartedAt(IntPtr process)
    {
        long creation, exit, kernel, user;
        return GetProcessTimes(process, out creation, out exit, out kernel, out user) ? creation : 0;
    }

    static bool Running(IntPtr process)
    {
        return WaitForSingleObject(process, 0) != WAIT_OBJECT_0;
    }

    // Adds every child, and child of a child, of what is already held. A child must have started
    // after its parent, so an unrelated process that inherited a dead parent's number is left alone.
    // The handles are kept open, so no number in the tree can be given to another process meanwhile.
    static void Gather(Dictionary<uint, IntPtr> tree)
    {
        var parents = new List<KeyValuePair<uint, uint>>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) return;
        var e = new PROCESSENTRY32();
        e.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
        for (bool more = Process32FirstW(snapshot, ref e); more; more = Process32NextW(snapshot, ref e))
            parents.Add(new KeyValuePair<uint, uint>(e.th32ProcessID, e.th32ParentProcessID));
        CloseHandle(snapshot);
        for (bool grew = true; grew;)
        {
            grew = false;
            foreach (var p in parents)
            {
                if (p.Key == 0 || p.Key == GetCurrentProcessId() || tree.ContainsKey(p.Key) || !tree.ContainsKey(p.Value)) continue;
                IntPtr child = OpenProcess(ACCESS, false, p.Key);
                if (child == IntPtr.Zero) continue;
                if (StartedAt(child) < StartedAt(tree[p.Value])) { CloseHandle(child); continue; }
                tree.Add(p.Key, child);
                grew = true;
            }
        }
    }

    // Asks the session's window to close, only when every program on that console is in the tree.
    static void AskToClose(uint id, Dictionary<uint, IntPtr> tree)
    {
        FreeConsole();
        if (!AttachConsole(id)) return;
        var on = new uint[256];
        uint n = GetConsoleProcessList(on, (uint)on.Length);
        IntPtr window = GetConsoleWindow();
        FreeConsole(); // before the window is told to close, so that this program is not closed with it
        if (window == IntPtr.Zero || n == 0 || n > on.Length) return;
        for (int i = 0; i < n; i++)
            if (on[i] != GetCurrentProcessId() && !tree.ContainsKey(on[i])) return;
        PostMessageW(window, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
    }

    static int End(uint id, long started)
    {
        IntPtr root = id > 4 ? OpenProcess(ACCESS, false, id) : IntPtr.Zero;
        if (root == IntPtr.Zero || StartedAt(root) != started || !Running(root))
        {
            Console.Out.Write("gone");
            return 1;
        }
        // Written before the console is touched: after that, standard output still points where it did.
        var output = Console.Out;
        var tree = new Dictionary<uint, IntPtr>();
        tree.Add(id, root);
        Gather(tree);
        AskToClose(id, tree);
        WaitForSingleObject(root, 5000);
        Gather(tree);
        foreach (var p in tree.Values)
            if (Running(p)) TerminateProcess(p, 1);
        bool all = true;
        foreach (var p in tree.Values)
        {
            if (WaitForSingleObject(p, 5000) != WAIT_OBJECT_0) all = false;
            CloseHandle(p);
        }
        output.Write(all ? "ended" : "failed");
        return all ? 0 : 1;
    }

    static int Notify(string title, string message)
    {
        using (var icon = new System.Windows.Forms.NotifyIcon())
        {
            icon.Icon = System.Drawing.SystemIcons.Information;
            icon.Text = "DashLamp";
            icon.Visible = true;
            icon.ShowBalloonTip(8000, title, message, System.Windows.Forms.ToolTipIcon.Info);
            var end = DateTime.UtcNow.AddSeconds(10);
            while (DateTime.UtcNow < end)
            {
                System.Windows.Forms.Application.DoEvents();
                System.Threading.Thread.Sleep(50);
            }
            icon.Visible = false;
        }
        return 0;
    }
}
