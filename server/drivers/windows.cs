// One JSON line per action, like mac.js. The app asks for permission. Here we
// check that each action still goes to the window that got that permission.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Serialization.Json;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("Manyrein driver")]
[assembly: System.Reflection.AssemblyProduct("Manyrein")]
[assembly: System.Reflection.AssemblyCompany("Manyrein")]

public class ProgramInfo {
    public string name, id, window;
    public int pid;
    public long hwnd;
    public bool front;
}

public class Args {
    public string app, text, kind, button, what;
    public ProgramInfo target, drop;
    public int x, y, dx, dy, number, count, flags, code, times, pixels;
    public int[] area, frame;
    public bool menu;
    public string[] words;
}

public class Request {
    public int id;
    public string name;
    public Args args;
}

class Driver {
    delegate bool Visitor(IntPtr window, IntPtr state);

    [DllImport("user32")] static extern bool EnumWindows(Visitor visit, IntPtr state);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Bounds rect);
    [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32", CharSet=CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder title, int length);
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32")] static extern bool ShowWindowAsync(IntPtr window, int what);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr child, int which);
    [DllImport("user32")] static extern bool PrintWindow(IntPtr window, IntPtr dc, int flags);
    [DllImport("user32")] static extern bool SetProcessDPIAware();
    [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("kernel32")] static extern uint GetCurrentThreadId();
    [DllImport("user32", CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, int length, out int needed);
    [DllImport("shcore")] static extern int SetProcessDpiAwareness(int awareness);
    [DllImport("kernel32")] internal static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32")] internal static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32", CharSet=CharSet.Unicode)]
    internal static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int length);

    struct Bounds { public int left, top, right, bottom; }

    static List<IntPtr> Windows() {
        var list = new List<IntPtr>();
        EnumWindows((h, unused) => {
            if (IsWindowVisible(h) && Title(h).Length > 0) list.Add(h);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static string Title(IntPtr h) {
        var title = new StringBuilder(1024);
        GetWindowText(h, title, title.Capacity);
        return title.ToString();
    }

    static int Pid(IntPtr h) {
        int pid;
        GetWindowThreadProcessId(h, out pid);
        return pid;
    }

    static int[] Frame(IntPtr h) {
        Bounds b;
        if (!GetWindowRect(h, out b) || IsIconic(h)) return null;
        return new [] { b.left, b.top, b.right - b.left, b.bottom - b.top };
    }

    static ProgramInfo Describe(IntPtr h) {
        var pid = Pid(h);
        if (pid == 0) throw new Exception("Windows could not find a window there. Look again.");
        var process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) throw new Exception("Windows keeps this program private.");
        try {
            var path = new StringBuilder(32768);
            var length = path.Capacity;
            if (!QueryFullProcessImageName(process, 0, path, ref length))
                throw new Exception("Windows could not identify that program.");
            var file = path.ToString();
            return new ProgramInfo {
                name = Path.GetFileNameWithoutExtension(file), id = file, pid = pid,
                hwnd = h.ToInt64(), window = Title(h), front = h == GetForegroundWindow()
            };
        } finally { CloseHandle(process); }
    }

    static IEnumerable<ProgramInfo> Programs() {
        foreach (var h in Windows()) {
            ProgramInfo info;
            try { info = Describe(h); }
            catch { continue; } // Windows keeps some system programs private.
            yield return info;
        }
    }

    static string DesktopName(IntPtr h) {
        var name = new StringBuilder(256);
        int needed;
        return GetUserObjectInformation(h, 2, name, name.Capacity * 2, out needed) ? name.ToString() : null;
    }

    // A locked session or a Windows security prompt can leave our own windows
    // visible to UI Automation although nobody can use this desktop.
    static bool Interactive() {
        var desktop = OpenInputDesktop(0, false, 1); // DESKTOP_READOBJECTS
        if (desktop == IntPtr.Zero) return false;
        try {
            var name = DesktopName(desktop);
            return name != null && name == DesktopName(GetThreadDesktop(GetCurrentThreadId()));
        } finally { CloseDesktop(desktop); }
    }

    static object Status() {
        bool active = Interactive();
        ProgramInfo front = null;
        try { front = Describe(GetForegroundWindow()); } catch {}
        return new {
            control = active, screen = active, front,
            programs = Programs().GroupBy(p => p.pid).Select(g => new { g.First().name, pid = g.Key }).ToArray(),
            screens = Screen.AllScreens.OrderByDescending(s => s.Primary).Select(s => {
                var b = s.Bounds;
                return new [] { b.X, b.Y, b.Width, b.Height, 1 };
            }).ToArray()
        };
    }

    static IntPtr Find(string name) {
        if (String.IsNullOrWhiteSpace(name)) return GetForegroundWindow();
        var wanted = Regex.Replace(name.Trim(), @"\.exe$", "", RegexOptions.IgnoreCase);
        var apps = Programs().ToList();
        var found = apps.FirstOrDefault(p =>
            p.id.Equals(name, StringComparison.OrdinalIgnoreCase) ||
            p.name.Equals(wanted, StringComparison.OrdinalIgnoreCase) ||
            p.window.Equals(name, StringComparison.OrdinalIgnoreCase))
            ?? apps.FirstOrDefault(p => p.name.IndexOf(wanted, StringComparison.OrdinalIgnoreCase) >= 0);
        if (found == null) throw new Exception("That program is not running.");
        return new IntPtr(found.hwnd);
    }

    static IntPtr Under(int x, int y) {
        return GetAncestor(WindowFromPoint(new Point(x, y)), 2); // GA_ROOT
    }

    static bool Private(ProgramInfo p) {
        return Regex.IsMatch(p.name,
            @"1password|bitwarden|lastpass|dashlane|keepass|enpass|nordpass|proton\.?pass|manyrein|" +
            @"^(consent|credentialuibroker|logonui|lockapp|winlogon|useroobebroker|passwords|keeper|windowssecurity)$",
            RegexOptions.IgnoreCase) || Regex.IsMatch(p.window,
            @"^(\(\d+\) )?Manyrein($| [–—-] )|^(Windows Security|Windows Credentials|User Account Control)$",
            RegexOptions.IgnoreCase);
    }

    static IntPtr Check(ProgramInfo p, bool inFront = false) {
        if (p == null) throw new Exception("Choose a window first.");
        var h = new IntPtr(p.hwnd);
        var now = Describe(h);
        if (now.pid != p.pid || now.id != p.id || !IsWindowVisible(h))
            throw new Exception("That window closed or changed. Look again.");
        if (Private(now)) throw new Exception("That window is off limits.");
        if (inFront && h != GetForegroundWindow()) throw new Exception("Another window is in front. Look again.");
        return h;
    }

    static void CheckPoint(ProgramInfo p, int x, int y) {
        if (Check(p) != Under(x, y)) throw new Exception("Something else covers that place. Look again.");
    }

    // Keep the same number for as long as UI Automation knows the element.
    // Never reuse a number for another program or window.
    static int next;
    static Dictionary<string, int> known = new Dictionary<string, int>();
    static Dictionary<int, AutomationElement> controls = new Dictionary<int, AutomationElement>();

    static int NumberOf(ProgramInfo app, AutomationElement element) {
        var key = app.pid + ":" + app.hwnd + ":" + String.Join(",", element.GetRuntimeId());
        int n;
        if (!known.TryGetValue(key, out n)) {
            if (known.Count >= 30000) {
                known.Clear();
                controls.Clear();
            }
            known[key] = n = ++next;
        }
        controls[n] = element;
        return n;
    }

    static AutomationElement Control(Args args) {
        Check(args.target);
        AutomationElement element;
        if (!controls.TryGetValue(args.number, out element) || element.Current.ProcessId != args.target.pid ||
            !element.Current.IsEnabled) throw new Exception("That control is gone or disabled. Look again.");
        return element;
    }

    static string Role(ControlType type) {
        if (type == ControlType.Button) return "AXButton";
        if (type == ControlType.Edit) return "AXTextField";
        if (type == ControlType.Document) return "AXTextArea";
        if (type == ControlType.Text) return "AXStaticText";
        if (type == ControlType.CheckBox) return "AXCheckBox";
        if (type == ControlType.RadioButton) return "AXRadioButton";
        if (type == ControlType.ComboBox) return "AXComboBox";
        if (type == ControlType.Hyperlink) return "AXLink";
        if (type == ControlType.Slider) return "AXSlider";
        if (type == ControlType.Spinner) return "AXIncrementor";
        if (type == ControlType.MenuItem) return "AXMenuItem";
        if (type == ControlType.TabItem) return "AXButton";
        if (type == ControlType.SplitButton) return "AXMenuButton";
        if (type == ControlType.ListItem || type == ControlType.TreeItem || type == ControlType.DataItem)
            return "AXRow";
        if (type == ControlType.Image) return "AXImage";
        return "";
    }

    static string Short(string text) {
        return text == null || text.Length < 2000 ? text : text.Substring(0, 2000);
    }

    static string Value(AutomationElement element, string role) {
        object p;
        if ((role == "AXRadioButton" || role == "AXCheckBox") &&
            element.TryGetCurrentPattern(TogglePattern.Pattern, out p))
            return ((TogglePattern)p).Current.ToggleState == ToggleState.On ? "1" : "0";
        if (role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox") {
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out p))
                return Short(((ValuePattern)p).Current.Value);
            if (element.TryGetCurrentPattern(TextPattern.Pattern, out p))
                return ((TextPattern)p).DocumentRange.GetText(2000);
        }
        return null;
    }

    class Outline {
        public List<object> list = new List<object>();
        public bool cut;
        Stopwatch elapsed = Stopwatch.StartNew();
        TreeWalker walk = TreeWalker.ControlViewWalker;
        int count;

        public void Visit(AutomationElement e, Args args, int depth) {
            if (depth > 60 || ++count > 1500 || elapsed.ElapsedMilliseconds > 3000) { cut = true; return; }
            try {
                var here = e.Current;
                if (here.ProcessId != args.target.pid) return;
                var type = here.ControlType;
                var secret = here.IsPassword;
                var role = secret ? "AXSecureTextField" : Role(type);
                var b = here.BoundingRectangle;
                if (depth == 0 || (role != "" && (!args.menu || role == "AXMenuItem"))) {
                    var frame = b.IsEmpty ? new int[4] :
                        new [] { (int)b.X, (int)b.Y, (int)b.Width, (int)b.Height };
                    object p;
                    list.Add(new {
                        number = NumberOf(args.target, e), role, depth, frame,
                        subrole = type == ControlType.TabItem ? "AXTabButton" : "",
                        title = secret ? "Password" : Short(here.Name),
                        value = secret ? null : Value(e, role),
                        focused = here.HasKeyboardFocus, enabled = here.IsEnabled,
                        selected = (type == ControlType.RadioButton || type == ControlType.TabItem ||
                            role == "AXRow") && e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)
                            && ((SelectionItemPattern)p).Current.IsSelected
                    });
                }
                if (secret) return;
                for (var child = walk.GetFirstChild(e); child != null && !cut; child = walk.GetNextSibling(child))
                    Visit(child, args, depth + 1);
            } catch (ElementNotAvailableException) {} // changed while we looked
              catch (InvalidOperationException) {}
              catch (COMException) {}
        }
    }

    static object Look(Args args) {
        var h = Check(args.target);
        var outline = new Outline();
        outline.Visit(AutomationElement.FromHandle(h), args, 0);
        var windows = Windows().Where(w => Pid(w) == args.target.pid).Take(20).Select(Title).ToArray();
        return new { app = Describe(Check(args.target)), windows, outline.list, outline.cut };
    }

    static bool Press(AutomationElement e) {
        object p;
        if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) ((InvokePattern)p).Invoke();
        else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) ((TogglePattern)p).Toggle();
        else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) ((SelectionItemPattern)p).Select();
        else if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) {
            var button = (ExpandCollapsePattern)p;
            if (button.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) button.Expand();
            else button.Collapse();
        } else return false;
        return true;
    }

    static bool Fill(AutomationElement e, string text) {
        object p;
        if (!e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return false;
        var field = (ValuePattern)p;
        if (field.Current.IsReadOnly) return false;
        field.SetValue(text);
        return true;
    }

    static string MenuName(string text) {
        return Regex.Replace(text.Split('\t')[0].Trim().Replace("&", ""), @"(\.\.\.|…)$", "").ToLowerInvariant();
    }

    // Submenus on Windows can be separate popup windows. Only follow a popup
    // that belongs to this process and appeared after opening the previous item.
    static void Menu(Args args) {
        var h = Check(args.target, true);
        var root = AutomationElement.FromHandle(h);
        var item = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem);
        for (int index = 0; index < args.words.Length; index++) {
            Check(args.target, true);
            var word = MenuName(args.words[index]);
            var entries = root.FindAll(TreeScope.Descendants, item).Cast<AutomationElement>()
                .Where(e => e.Current.ProcessId == args.target.pid).ToList();
            var match = entries.FirstOrDefault(e => MenuName(e.Current.Name) == word);
            if (match == null) throw new Exception("No such menu item. There are: " +
                String.Join(", ", entries.Take(40).Select(e => e.Current.Name)));
            if (!match.Current.IsEnabled) throw new Exception("That item is disabled right now.");
            object pattern;
            if (index + 1 == args.words.Length) {
                if (!Press(match)) throw new Exception("The menu did not react.");
                return;
            }
            var old = Popups(args.target.pid);
            if (match.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
                ((ExpandCollapsePattern)pattern).Expand();
            else if (!Press(match)) throw new Exception("The menu did not open.");
            Thread.Sleep(200);
            var popup = Popups(args.target.pid).Except(old).FirstOrDefault();
            root = popup != IntPtr.Zero ? AutomationElement.FromHandle(popup) : match;
        }
    }

    static List<IntPtr> Popups(int pid) {
        var found = new List<IntPtr>();
        EnumWindows((h, state) => {
            if (IsWindowVisible(h) && pid == Pid(h)) found.Add(h);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint type; public Event data; }
    [StructLayout(LayoutKind.Explicit)]
    struct Event {
        [FieldOffset(0)] public Keyboard key;
        [FieldOffset(0)] public Mouse mouse;
    }
    struct Keyboard {
        public ushort code, scan;
        public uint flags, time;
        public UIntPtr extra;
    }
    struct Mouse {
        public int x, y, delta;
        public uint flags, time;
        public UIntPtr extra;
    }
    [DllImport("user32")] static extern uint SendInput(uint count, Input[] input, int size);
    [DllImport("user32")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32")] static extern bool SetCursorPos(int x, int y);

    static Input Key(int code, bool up = false, char character = '\0') {
        var flags = (up ? 2u : 0u) | (code == 0 ? 4u : 0u);
        return new Input { type = 1, data = new Event { key = new Keyboard {
            code = (ushort)code, scan = character, flags = flags
        }}};
    }

    static Input MouseEvent(uint flags, int delta = 0) {
        return new Input { data = new Event { mouse = new Mouse { flags = flags, delta = delta } } };
    }

    static void Send(params Input[] events) {
        if (SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) != events.Length)
            throw new Exception("Windows did not allow that input.");
    }

    static void HandsFree() {
        foreach (var key in new [] {1, 2, 4, 16, 17, 18, 91, 92})
            if (GetAsyncKeyState(key) < 0) throw new Exception("A mouse button or key is down. Try again later.");
    }

    static void Chord(int flags, Input down, Input up) {
        var held = new List<int>();
        if ((flags & 0x140000) != 0) held.Add(17); // control, also for Mac command shortcuts
        if ((flags & 0x20000) != 0) held.Add(16);
        if ((flags & 0x80000) != 0) held.Add(18);
        var batch = held.Select(k => Key(k)).ToList();
        batch.Add(down);
        batch.Add(up);
        held.Reverse();
        batch.AddRange(held.Select(k => Key(k, true)));
        Send(batch.ToArray());
    }

    static void Keys(Args args) {
        HandsFree();
        for (int i = 0; i < Math.Max(1, args.times); i++) {
            Check(args.target, true);
            Chord(args.flags, Key(args.code), Key(args.code, true));
            Thread.Sleep(25);
        }
    }

    // Send Unicode characters without borrowing or replacing the user's clipboard.
    static void TypeText(Args args) {
        HandsFree();
        var text = args.text.Replace("\r\n", "\n");
        for (int i = 0; i < text.Length; i += 32) {
            var events = new List<Input>();
            foreach (var c in text.Substring(i, Math.Min(32, text.Length - i))) {
                var ch = c == '\n' ? '\r' : c;
                events.Add(Key(0, false, ch));
                events.Add(Key(0, true, ch));
            }
            Check(args.target, true);
            Send(events.ToArray());
            Thread.Sleep(10);
        }
    }

    static void Pointer(Args args) {
        HandsFree();
        CheckPoint(args.target, args.x, args.y);
        if (!SetCursorPos(args.x, args.y)) throw new Exception("The mouse did not move.");
        Thread.Sleep(25);
        CheckPoint(args.target, args.x, args.y);
        if (args.kind == "scroll") {
            if (args.dx != 0) Send(MouseEvent(0x1000, -120 * args.dx));
            if (args.dy != 0) Send(MouseEvent(0x800, 120 * args.dy));
        } else if (args.kind == "drag") {
            CheckPoint(args.drop, args.dx, args.dy);
            Send(MouseEvent(2));
            try {
                for (int i = 1; i <= 12; i++) {
                    SetCursorPos(args.x + (args.dx - args.x) * i / 12, args.y + (args.dy - args.y) * i / 12);
                    Thread.Sleep(15);
                }
                CheckPoint(args.drop, args.dx, args.dy);
            } catch {
                SetCursorPos(args.x, args.y);
                throw;
            } finally { Send(MouseEvent(4)); }
        } else {
            uint down = args.button == "right" ? 8u : args.button == "middle" ? 32u : 2u;
            for (int i = 0; i < args.count; i++) {
                CheckPoint(args.target, args.x, args.y);
                Chord(args.flags, MouseEvent(down), MouseEvent(down * 2));
                Thread.Sleep(45);
            }
        }
    }

    // PrintWindow copies just the allowed window, including the part covered
    // by other programs. Never fall back to a screen grab if it fails.
    static object Picture(Args args) {
        var area = new Rectangle(args.area[0], args.area[1], args.area[2], args.area[3]);
        var width = args.pixels;
        var height = Math.Max(1, (int)Math.Round((double)width * area.Height / area.Width));
        var size = args.frame == null ? area.Size : new Size(args.frame[2], args.frame[3]);
        if ((long)size.Width * size.Height > 50000000 || height > 8192)
            throw new Exception("That picture is too large. Try a smaller part.");
        using (var source = new Bitmap(size.Width, size.Height)) {
            using (var g = Graphics.FromImage(source)) {
                if (args.target == null) {
                    g.CopyFromScreen(area.Location, Point.Empty, size);
                    foreach (var p in Programs().Where(Private)) {
                        var frame = Frame(new IntPtr(p.hwnd));
                        if (frame != null)
                            g.FillRectangle(Brushes.Black, frame[0] - area.X, frame[1] - area.Y, frame[2], frame[3]);
                    }
                    area.Location = Point.Empty;
                } else {
                    var h = Check(args.target);
                    if (!args.frame.SequenceEqual(Frame(h) ?? new int[0])) throw new Exception("The window moved.");
                    var dc = g.GetHdc();
                    try {
                        if (!PrintWindow(h, dc, 2)) throw new Exception("That window cannot be captured.");
                    } finally { g.ReleaseHdc(dc); }
                    Check(args.target);
                    area.Offset(-args.frame[0], -args.frame[1]);
                }
            }
            using (var image = new Bitmap(width, height))
            using (var g = Graphics.FromImage(image))
            using (var stream = new MemoryStream()) {
                g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                g.DrawImage(source, new Rectangle(0, 0, width, height), area, GraphicsUnit.Pixel);
                image.Save(stream, ImageFormat.Jpeg);
                return new { image = Convert.ToBase64String(stream.ToArray()), width, height };
            }
        }
    }

    // Search installed programs, never the project or PATH.
    static ProgramInfo Installed(string name) {
        name = Regex.Replace(name.Trim(), @"\.exe$", "", RegexOptions.IgnoreCase);
        switch (name.ToLowerInvariant()) {
            case "calculator": name = "calc"; break;
            case "file explorer": name = "explorer"; break;
            case "paint": name = "mspaint"; break;
            case "microsoft edge": name = "msedge"; break;
            case "google chrome": name = "chrome"; break;
        }
        if (Regex.IsMatch(name, @"[\\/:*?""<>|]") || name.Length == 0)
            throw new Exception("Use a program name or a full path.");
        var exe = name + ".exe";
        var key = @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe;
        var installed = (Registry.GetValue(key, "", null) as string ?? "").Trim('"');
        var system = Environment.SystemDirectory;
        var file = new [] { Path.Combine(system, exe), Path.Combine(Path.GetDirectoryName(system), exe), installed }
            .FirstOrDefault(path => Regex.IsMatch(path, @"^[a-zA-Z]:\\.*\.exe$", RegexOptions.IgnoreCase) &&
                File.Exists(path));
        if (file == null) throw new Exception("No such program in the usual folders. Try its full path.");
        return new ProgramInfo { id = file, name = Path.GetFileNameWithoutExtension(file) };
    }

    static object ClipboardText(string value) {
        string text = null;
        Exception problem = null;
        var thread = new Thread(() => {
            try {
                if (value == null) text = Clipboard.GetText();
                else if (value.Length == 0) Clipboard.Clear();
                else Clipboard.SetText(value);
            } catch (Exception ex) { problem = ex; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (problem != null) throw problem;
        return new { text };
    }

    static object Act(string name, Args a) {
        if (name != "status" && name != "installed" && !Interactive())
            throw new Exception("The desktop is not available. Unlock Windows or close the system prompt first.");
        switch (name) {
            case "status": return Status();
            case "ahead": return Describe(GetForegroundWindow());
            case "where": return new { x = Cursor.Position.X, y = Cursor.Position.Y };
            case "under": return Describe(Under(a.x, a.y));
            case "window":
                var h = a.target == null ? Find(a.app) : Check(a.target);
                return new { app = Describe(h), frame = Frame(h), id = h.ToInt64() };
            case "front":
                var window = Check(a.target);
                if (IsIconic(window)) ShowWindowAsync(window, 9);
                SetForegroundWindow(window);
                return true;
            case "look": return Look(a);
            case "press": return new { done = Press(Control(a)) };
            case "fill": return new { done = Fill(Control(a), a.text) };
            case "focus": Control(a).SetFocus(); return true;
            case "key": Keys(a); return true;
            case "type": TypeText(a); return true;
            case "mouse": Pointer(a); return true;
            case "menu": Menu(a); return true;
            case "picture": return Picture(a);
            case "clipboard": return ClipboardText(a.text);
            case "installed": return Installed(a.what);
            case "open":
                using (Process.Start(new ProcessStartInfo(a.what) { UseShellExecute = true })) {}
                return true;
            default: throw new Exception("The screen driver does not know this action.");
        }
    }

    static int Main(string[] args) {
        if (args.Length > 3 && args[0] == "guard") return Guard.Run(args[1], int.Parse(args[2]), args[3]);
        return args.Length > 0 && args[0] == "programs" ? Processes.List() : Serve();
    }

    static int Serve() {
        try { SetProcessDpiAwareness(2); } catch { SetProcessDPIAware(); }
        var reader = new DataContractJsonSerializer(typeof(Request));
        var json = new JavaScriptSerializer { MaxJsonLength = 16000000 };
        using (var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
            output.AutoFlush = true;
            string line;
            while ((line = input.ReadLine()) != null) {
                int id = 0;
                try {
                    Request request;
                    using (var s = new MemoryStream(Encoding.UTF8.GetBytes(line)))
                        request = (Request)reader.ReadObject(s);
                    id = request.id;
                    var result = Act(request.name, request.args);
                    output.WriteLine(json.Serialize(new { id, result }));
                } catch (Exception ex) {
                    output.WriteLine(json.Serialize(new { id, error = ex.Message }));
                }
            }
        }
        return 0;
    }
}

// All running programs with their number, name, file and start. Windows' own tools make this list
// again for every program they are asked about, which can add up to minutes.
static class Processes {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Entry {
        public uint Size, Usage;
        public int Id;
        public IntPtr Heap;
        public uint Module, Threads;
        public int Parent, Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Name;
    }
    [DllImport("kernel32")] static extern IntPtr CreateToolhelp32Snapshot(uint what, uint id);
    [DllImport("kernel32", CharSet=CharSet.Unicode)]
    static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32", CharSet=CharSet.Unicode)]
    static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32")]
    static extern bool GetProcessTimes(IntPtr process, out long start, out long end, out long kernel, out long user);

    public static int List() {
        var list = new List<object>();
        var snapshot = CreateToolhelp32Snapshot(2, 0);
        var entry = new Entry { Size = (uint)Marshal.SizeOf(typeof(Entry)) };
        for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) {
            string file = null, since = null;
            var process = Driver.OpenProcess(0x1000, false, entry.Id);
            if (process != IntPtr.Zero) {
                var path = new StringBuilder(32768);
                var length = path.Capacity;
                long start, unused;
                if (Driver.QueryFullProcessImageName(process, 0, path, ref length)) file = path.ToString();
                if (GetProcessTimes(process, out start, out unused, out unused, out unused) && start > 0)
                    since = DateTime.FromFileTime(start).ToString("yyyy-MM-dd HH:mm");
                Driver.CloseHandle(process);
            }
            list.Add(new { id = entry.Id, name = entry.Name, file, since });
        }
        Driver.CloseHandle(snapshot);
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
            output.Write(new JavaScriptSerializer { MaxJsonLength = 16000000 }.Serialize(list));
        return 0;
    }
}

// Runs one command of the app in the engine's sandbox, where the engine can neither end it nor
// keep its time limit if something that the command started hangs. Everything it starts belongs
// to one job, and Windows ends that job when this program leaves. It leaves as soon as the app
// no longer holds the file `held`, which also happens when the app crashes.
// It also lets the engine look at every program in the job. Git Bash closes what it starts for
// other accounts. Then the engine's proxy cannot see who is calling, and hangs up.
static class Guard {
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr SmallestSet, LargestSet;
        public uint Processes;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, MostProcessMemory, MostJobMemory;
    }
    [DllImport("kernel32", CharSet=CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr security, string name);
    [StructLayout(LayoutKind.Sequential)]
    struct News { public IntPtr Key, Port; }
    [DllImport("kernel32")]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
    [DllImport("kernel32")]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref News news, int size);
    [DllImport("kernel32")]
    static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr port, IntPtr key, uint threads);
    [DllImport("kernel32")]
    static extern bool GetQueuedCompletionStatus(IntPtr port, out uint what, out IntPtr key, out IntPtr id, uint wait);
    [DllImport("advapi32")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32")]
    static extern bool GetKernelObjectSecurity(IntPtr handle, int what, byte[] found, int size, out int needed);
    [DllImport("advapi32")] static extern bool SetKernelObjectSecurity(IntPtr handle, int what, byte[] wanted);
    [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();

    /// The command line behind the first words, exactly as it was written.
    static string After(int words) {
        string line = Environment.CommandLine;
        bool quoted = false;
        int at = 0;
        for (; words > 0 && at < line.Length; at++) {
            if (line[at] == '"') quoted = !quoted;
            else if (line[at] == ' ' && !quoted && line[at - 1] != ' ') words--;
        }
        return line.Substring(at);
    }

    static bool IsHeld(string file) {
        try {
            using (new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.None)) return false;
        } catch (FileNotFoundException) {
            return false;
        } catch (IOException) {
            return true; // somebody has it open
        } catch (UnauthorizedAccessException) {
            return true; // then only the time limit ends the command
        }
    }

    /// Lets everybody with an account do one thing with a process or its token, apart from who may already.
    static void Allow(IntPtr handle, int right) {
        int size;
        GetKernelObjectSecurity(handle, 4, null, 0, out size); // 4: the list of who may do what
        var bytes = new byte[size];
        if (!GetKernelObjectSecurity(handle, 4, bytes, size, out size)) return;
        var rules = new RawSecurityDescriptor(bytes, 0);
        if (rules.DiscretionaryAcl == null) return; // everybody may do everything
        var all = new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null);
        rules.DiscretionaryAcl.InsertAce(
            rules.DiscretionaryAcl.Count,
            new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, right, all, false, null));
        bytes = new byte[rules.BinaryLength];
        rules.GetBinaryForm(bytes, 0);
        SetKernelObjectSecurity(handle, 4, bytes);
    }

    /// Hears of every new program in the job, before it can open a connection.
    static void Introduce(IntPtr port) {
        uint what;
        IntPtr key, id, token;
        while (true) {
            if (!GetQueuedCompletionStatus(port, out what, out key, out id, 0xFFFFFFFF) || what != 6) continue;
            var process = Driver.OpenProcess(0x61000, false, (int)id); // read and change the rules, and look
            if (process == IntPtr.Zero) continue;
            try {
                Allow(process, 0x1000); // PROCESS_QUERY_LIMITED_INFORMATION
                if (!OpenProcessToken(process, 0x60000, out token)) continue;
                Allow(token, 8); // TOKEN_QUERY
                Driver.CloseHandle(token);
            } catch (Exception) {
                // Then this one has no network.
            } finally {
                Driver.CloseHandle(process);
            }
        }
    }

    public static int Run(string held, int limit, string program) {
        var limits = new Limits { Flags = 0x2000 }; // end all when the last handle is closed
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits));
        var news = new News { Port = CreateIoCompletionPort((IntPtr)(-1), IntPtr.Zero, IntPtr.Zero, 1) };
        SetInformationJobObject(job, 7, ref news, Marshal.SizeOf(news));
        new Thread(() => Introduce(news.Port)) { IsBackground = true }.Start();
        AssignProcessToJobObject(job, GetCurrentProcess());
        var clock = Stopwatch.StartNew();
        Process child;
        try {
            child = Process.Start(new ProcessStartInfo(program, After(5)) { UseShellExecute = false });
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.Message);
            return 127;
        }
        while (!child.WaitForExit(100)) {
            if (!IsHeld(held)) return 143;
            if (clock.ElapsedMilliseconds > limit) return 124;
        }
        return child.ExitCode;
    }
}
