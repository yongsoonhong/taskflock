// taskherd desktop app. Built with the C# 5 compiler that ships with Windows, so no newer syntax.
// All logic stays in the Node process it starts ("main.js _feed"): this file only shows and sends.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

[assembly: AssemblyTitle("taskherd")]
[assembly: AssemblyProduct("taskherd")]
[assembly: AssemblyVersion("0.1.0.0")]

static class Text
{
    public static bool Chinese;

    static readonly Dictionary<string, string[]> All = new Dictionary<string, string[]> {
        { "pending", new[] { "Not started", "未开始" } }, { "queued", new[] { "Waiting", "等待中" } },
        { "running", new[] { "Running", "在跑" } }, { "done", new[] { "Done", "做完" } },
        { "blocked", new[] { "Needs you", "等你决定" } }, { "stalled", new[] { "Quiet", "没动静" } },
        { "failed", new[] { "Failed", "失败" } }, { "cancelled", new[] { "Stopped", "已停止" } },
        { "nRunning", new[] { "running", "在跑" } }, { "nDone", new[] { "done", "做完" } },
        { "nStuck", new[] { "stuck", "卡住" } }, { "nWaiting", new[] { "waiting", "等待" } }, { "nStopped", new[] { "stopped", "已停止" } },
        { "hint", new[] { "Reply or ask for a change…", "回复，或说要改什么…" } }, { "send", new[] { "Send", "发送" } },
        { "stop", new[] { "Stop this task", "停止这个任务" } }, { "stopAll", new[] { "Stop all", "全部停止" } },
        { "start", new[] { "Start", "开始" } }, { "open", new[] { "＋ Open epic file", "＋ 打开任务文件" } },
        { "session", new[] { "session", "会话" } }, { "runs", new[] { "runs", "运行次数" } },
        { "emptyTitle", new[] { "Nothing here yet", "还没有任务" } },
        { "emptyText", new[] { "Ask Claude Code to split your work with taskherd, or open an epic file.", "让 Claude Code 用 taskherd 拆分工作，或者打开一个任务文件。" } },
        { "loading", new[] { "Connecting…", "正在连接…" } },
        { "lost", new[] { "The connection to taskherd was lost. Trying again…", "和 taskherd 的连接断了，正在重试…" } },
        { "noNode", new[] { "Node.js was not found. Install Node.js 24 or later.", "找不到 Node.js，请安装 24 或以上版本。" } },
        { "noBuild", new[] { "taskherd is not built. Run \"npm run build\" first.", "taskherd 还没构建，请先运行 npm run build。" } },
        { "pin", new[] { "Keep on top", "置顶" } }, { "min", new[] { "Minimize", "最小化" } }, { "close", new[] { "Close (tasks keep running)", "关闭（任务会继续跑）" } },
        { "prev", new[] { "Previous epic", "上一个" } }, { "next", new[] { "Next epic", "下一个" } }, { "lang", new[] { "中文", "EN" } },
        { "filter", new[] { "Epic file", "任务文件" } }
    };

    static readonly Dictionary<string, string> Activity = new Dictionary<string, string> {
        { "preparing", "准备中" }, { "started", "已启动" }, { "thinking", "思考中" }, { "reporting", "正在总结" }, { "stopping", "正在停止" },
        { "waiting for a free slot", "等空位" }
    };

    public static string Get(string key) { return All[key][Chinese ? 1 : 0]; }

    /// <summary>Translates taskherd's own phrases. What an agent wrote is left as it is.</summary>
    public static string Detail(string state, string detail)
    {
        if (!Chinese || (state != "running" && state != "queued")) return detail;
        if (Activity.ContainsKey(detail)) return Activity[detail];
        if (state != "queued" || !detail.StartsWith("waiting for ")) return detail;
        return "等 " + Regex.Replace(detail.Substring(12), @" \((\w+)\)", m => All.ContainsKey(m.Groups[1].Value) ? "（" + Get(m.Groups[1].Value) + "）" : m.Value).Replace("）, ", "）、");
    }
}

sealed class TaskItem : INotifyPropertyChanged
{
    static readonly Dictionary<string, Brush> Colors = new Dictionary<string, Brush> {
        { "pending", Paint("#6B7480") }, { "queued", Paint("#6B7480") }, { "running", Paint("#7C9CFF") }, { "done", Paint("#5FD38D") },
        { "blocked", Paint("#F0B45A") }, { "stalled", Paint("#F0B45A") }, { "failed", Paint("#FF7B72") }, { "cancelled", Paint("#6B7480") }
    };

    public event PropertyChangedEventHandler PropertyChanged;
    bool expanded;
    string message = "";
    string detail = "", state = "pending", branch = "", session = "", commit = "";
    int runs;

    public string Key { get; private set; }
    public string Title { get; private set; }
    public string Detail { get { return Text.Detail(state, detail); } }

    public TaskItem(string key, string title) { Key = key; Title = title; }

    public void Update(IDictionary<string, object> t)
    {
        state = (string)t["state"];
        detail = (t["detail"] as string ?? "").Trim();
        session = t["sessionId"] as string ?? "";
        commit = t["commit"] as string ?? "";
        branch = (string)t["branch"];
        runs = Convert.ToInt32(t["runs"]);
        Refresh();
    }

    public void Refresh() { Changed(""); } // an empty name means every property

    public bool Expanded { get { return expanded; } set { expanded = value; Changed("Expanded"); } }
    public string Message { get { return message; } set { message = value; Changed("Message"); Changed("NoMessage"); } }
    public bool NoMessage { get { return message.Length == 0; } }
    public bool HasDetail { get { return Detail.Length > 0; } }
    public bool Running { get { return state == "running"; } }
    public bool CanStop { get { return state == "running" || state == "stalled" || state == "queued"; } }
    public bool CanResume { get { return !CanStop && state != "pending"; } }
    public string StateText { get { return Text.Get(state); } }
    public string Spoken { get { return Key + " " + Title + ", " + StateText; } }
    public Brush Color { get { return Colors[state]; } }
    public string Hint { get { return Text.Get("hint"); } }
    public string SendText { get { return Text.Get("send"); } }
    public string StopText { get { return Text.Get("stop"); } }
    public string Facts
    {
        get
        {
            var parts = new List<string>();
            if (session.Length > 0) parts.Add(Text.Get("session") + " " + session.Substring(0, 8));
            if (commit.Length > 0) parts.Add("commit " + commit.Substring(0, 7));
            if (runs > 1) parts.Add(Text.Get("runs") + " " + runs);
            return string.Join("  ·  ", parts) + (parts.Count > 0 ? "\n" : "") + branch;
        }
    }

    void Changed(string name)
    {
        var h = PropertyChanged;
        if (h != null) h(this, new PropertyChangedEventArgs(name));
    }

    static Brush Paint(string hex)
    {
        var b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        b.Freeze();
        return b;
    }
}

/// <summary>The Node process that holds the logic. One JSON object per line, both ways.</summary>
sealed class Feed
{
    readonly Action<IDictionary<string, object>> received;
    readonly Action<string> failed;
    readonly Dispatcher ui = Dispatcher.CurrentDispatcher;
    Process process;
    bool closing;

    public Feed(Action<IDictionary<string, object>> received, Action<string> failed)
    {
        this.received = received;
        this.failed = failed;
    }

    public void Start()
    {
        var main = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"..\cli\main.js"));
        if (!File.Exists(main)) { failed("noBuild"); return; }
        var p = new Process {
            StartInfo = new ProcessStartInfo("node", "\"" + main + "\" _feed") {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true,
                StandardOutputEncoding = new UTF8Encoding(false)
            },
            EnableRaisingEvents = true
        };
        p.OutputDataReceived += (s, e) => {
            if (string.IsNullOrEmpty(e.Data)) return;
            var data = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Deserialize<Dictionary<string, object>>(e.Data);
            ui.BeginInvoke(new Action(() => received(data)));
        };
        p.Exited += (s, e) => ui.BeginInvoke(new Action(() => {
            if (closing) return;
            failed("lost");
            var retry = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
            retry.Tick += (a, b) => { retry.Stop(); if (!closing) Start(); };
            retry.Start();
        }));
        try { p.Start(); }
        catch (Win32Exception) { failed("noNode"); return; }
        process = p;
        p.BeginOutputReadLine();
    }

    public void Send(object request)
    {
        try
        {
            // The redirected writer would use the console code page, so write UTF-8 bytes directly.
            var bytes = new UTF8Encoding(false).GetBytes(new JavaScriptSerializer().Serialize(request) + "\n");
            process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
            process.StandardInput.BaseStream.Flush();
        }
        catch (Exception e)
        {
            if (!(e is IOException || e is InvalidOperationException || e is NullReferenceException)) throw;
            failed("lost");
        }
    }

    public void Stop()
    {
        closing = true;
        try { if (process != null) process.StandardInput.Close(); }
        catch (IOException) { }
    }
}

sealed class MainWindow
{
    public readonly Window Window;
    readonly Feed feed;
    readonly ObservableCollection<TaskItem> tasks = new ObservableCollection<TaskItem>();
    readonly DispatcherTimer toastTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(8) };
    readonly string settings;
    List<IDictionary<string, object>> epics;
    string current;
    string problem;

    public MainWindow()
    {
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("MainWindow.xaml")) Window = (Window)XamlReader.Load(s);
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("taskherd.ico"))
            Window.Icon = BitmapFrame.Create(s, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        Get<Image>("Logo").Source = Window.Icon;
        RenderOptions.SetBitmapScalingMode(Get<Image>("Logo"), BitmapScalingMode.HighQuality);

        var home = Environment.GetEnvironmentVariable("TASKHERD_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".taskherd");
        settings = Path.Combine(home, "app-language.txt");
        Text.Chinese = File.Exists(settings) ? File.ReadAllText(settings).Trim() == "zh" : CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";

        Get<ItemsControl>("Tasks").ItemsSource = tasks;
        Window.AddHandler(ButtonBase.ClickEvent, new RoutedEventHandler(Clicked));
        Window.PreviewKeyDown += SendWithEnter;
        Window.SourceInitialized += (s, e) => {
            var round = 2; // DWMWA_WINDOW_CORNER_PREFERENCE = round; ignored before Windows 11
            DwmSetWindowAttribute(new WindowInteropHelper(Window).Handle, 33, ref round, 4);
        };
        toastTimer.Tick += (s, e) => { toastTimer.Stop(); Get<Border>("Toast").Visibility = Visibility.Collapsed; };
        feed = new Feed(Received, key => { problem = key; if (key == "lost") Toast(Text.Get(key)); Render(); });
        Window.Closed += (s, e) => feed.Stop();
        Render();
        feed.Start();
    }

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    T Get<T>(string name) where T : class { return (T)Window.FindName(name); }

    void Received(IDictionary<string, object> m)
    {
        problem = null;
        switch ((string)m["type"])
        {
            case "status":
                epics = ((ArrayList)m["epics"]).Cast<IDictionary<string, object>>().ToList();
                Render();
                break;
            case "opened": // arrives just before the status that contains the new epic
                current = (string)m["epicId"];
                break;
            case "error":
                Toast((string)m["message"]);
                break;
        }
    }

    void Toast(string text)
    {
        Get<TextBlock>("ToastText").Text = text;
        Get<Border>("Toast").Visibility = Visibility.Visible;
        toastTimer.Stop();
        toastTimer.Start();
    }

    int Index { get { return Math.Max(0, epics.FindIndex(e => (string)e["id"] == current)); } }

    void Render()
    {
        foreach (var name in new[] { "Pin", "Min", "Close", "Prev", "Next" })
        {
            Get<ButtonBase>(name).ToolTip = Text.Get(name.ToLowerInvariant());
            System.Windows.Automation.AutomationProperties.SetName(Get<ButtonBase>(name), Text.Get(name.ToLowerInvariant()));
        }
        Get<Button>("Lang").Content = Text.Get("lang");
        Get<Button>("Open").Content = Text.Get("open");
        Get<Button>("StopAll").Content = Text.Get("stopAll");
        Get<Button>("Start").Content = Text.Get("start");

        var any = epics != null && epics.Count > 0;
        Get<Grid>("Summary").Visibility = any ? Visibility.Visible : Visibility.Collapsed;
        Get<StackPanel>("Empty").Visibility = any ? Visibility.Collapsed : Visibility.Visible;
        if (!any)
        {
            tasks.Clear();
            var stuck = problem == "noNode" || problem == "noBuild";
            Get<TextBlock>("EmptyTitle").Text = Text.Get(stuck || epics == null ? (stuck ? problem : "loading") : "emptyTitle");
            Get<TextBlock>("EmptyText").Text = epics == null ? "" : Text.Get("emptyText");
            Get<Button>("Open").IsEnabled = epics != null;
            Get<Button>("Start").Visibility = Get<Button>("StopAll").Visibility = Visibility.Collapsed;
            return;
        }

        var epic = epics[Index];
        Get<Button>("Open").IsEnabled = true;
        if ((string)epic["id"] != current || tasks.Count == 0) { current = (string)epic["id"]; tasks.Clear(); }
        var rows = ((ArrayList)epic["tasks"]).Cast<IDictionary<string, object>>().ToList();
        if (tasks.Count != rows.Count || !rows.Select(r => (string)r["key"]).SequenceEqual(tasks.Select(t => t.Key)))
        {
            tasks.Clear();
            foreach (var r in rows) tasks.Add(new TaskItem((string)r["key"], (string)r["title"]));
        }
        // Items are updated in place, so open cards and half-written replies survive.
        for (var i = 0; i < rows.Count; i++) tasks[i].Update(rows[i]);

        var counts = (IDictionary<string, object>)epic["counts"];
        Func<string, int> n = k => Convert.ToInt32(counts[k]);
        var parts = new List<string>();
        foreach (var c in new[] { new[] { "running", "nRunning" }, new[] { "stuck", "nStuck" }, new[] { "waiting", "nWaiting" }, new[] { "done", "nDone" }, new[] { "cancelled", "nStopped" } })
            if (n(c[0]) > 0) parts.Add(n(c[0]) + " " + Text.Get(c[1]));
        Get<TextBlock>("EpicName").Text = (string)epic["name"];
        Get<TextBlock>("Counts").Text = string.Join("  ·  ", parts);
        Get<TextBlock>("RingText").Text = n("done") + "/" + rows.Count;
        Get<System.Windows.Shapes.Path>("Ring").Data = Arc((double)n("done") / rows.Count);

        Get<StackPanel>("Pager").Visibility = epics.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        Get<TextBlock>("PageText").Text = (Index + 1) + "/" + epics.Count;
        Get<Button>("Prev").IsEnabled = Index > 0;
        Get<Button>("Next").IsEnabled = Index < epics.Count - 1;
        Get<Button>("Start").Visibility = rows.Any(r => (string)r["state"] == "pending") ? Visibility.Visible : Visibility.Collapsed;
        Get<Button>("StopAll").Visibility = tasks.Any(t => t.CanStop) ? Visibility.Visible : Visibility.Collapsed;
    }

    static Geometry Arc(double part)
    {
        const double c = 34, r = 31.5;
        if (part <= 0) return Geometry.Empty;
        if (part >= 1) return new EllipseGeometry(new Point(c, c), r, r);
        var a = part * 2 * Math.PI;
        var figure = new PathFigure { StartPoint = new Point(c, c - r) };
        figure.Segments.Add(new ArcSegment(new Point(c + r * Math.Sin(a), c - r * Math.Cos(a)), new Size(r, r), 0, part > 0.5, SweepDirection.Clockwise, true));
        return new PathGeometry(new[] { figure });
    }

    void Clicked(object sender, RoutedEventArgs e)
    {
        var button = e.OriginalSource as ButtonBase;
        if (button == null) return;
        var task = button.DataContext as TaskItem;
        switch (button.Tag as string)
        {
            case "close": Window.Close(); break;
            case "min": Window.WindowState = WindowState.Minimized; break;
            case "pin":
                Window.Topmost = !Window.Topmost;
                button.Foreground = Window.Topmost ? (Brush)Window.FindResource("Accent") : (Brush)Window.FindResource("Muted");
                break;
            case "lang":
                Text.Chinese = !Text.Chinese;
                try { File.WriteAllText(settings, Text.Chinese ? "zh" : "en"); } catch (IOException) { }
                Render();
                break;
            case "prev": Show(Index - 1); break;
            case "next": Show(Index + 1); break;
            case "start": feed.Send(new { action = "start", epicId = current }); break;
            case "stopall": feed.Send(new { action = "cancel", epicId = current }); break;
            case "stop": feed.Send(new { action = "cancel", epicId = current, key = task.Key }); break;
            case "resume": Reply(task); break;
            case "open":
                var dialog = new Microsoft.Win32.OpenFileDialog { Filter = Text.Get("filter") + " (*.json)|*.json" };
                if (dialog.ShowDialog(Window) == true) feed.Send(new { action = "open", file = dialog.FileName });
                break;
        }
    }

    void Show(int index)
    {
        current = (string)epics[index]["id"];
        tasks.Clear();
        Render();
        Get<ScrollViewer>("Scroll").ScrollToTop();
    }

    void Reply(TaskItem task)
    {
        if (task.Message.Trim().Length == 0) return;
        feed.Send(new { action = "resume", epicId = current, key = task.Key, message = task.Message.Trim() });
        task.Message = "";
    }

    void SendWithEnter(object sender, KeyEventArgs e)
    {
        // Enter also confirms Chinese input; that arrives as ImeProcessed, not Return.
        var box = e.OriginalSource as TextBox;
        if (e.Key != Key.Return || Keyboard.Modifiers != ModifierKeys.None || box == null || box.IsReadOnly) return;
        var task = box.DataContext as TaskItem;
        if (task == null) return;
        e.Handled = true;
        Reply(task);
    }

    /// <summary>Development aid: saves what the window shows as a PNG, then closes.</summary>
    public void Snapshot(string path, string expand, double seconds)
    {
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(seconds) };
        timer.Tick += (s, e) => {
            timer.Stop();
            foreach (var t in tasks) if (t.Key == expand) t.Expanded = true;
            Window.Dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle, new Action(() => {
                const double scale = 2;
                var bitmap = new RenderTargetBitmap((int)(Window.ActualWidth * scale), (int)(Window.ActualHeight * scale), 96 * scale, 96 * scale, PixelFormats.Pbgra32);
                bitmap.Render(Window);
                var png = new PngBitmapEncoder();
                png.Frames.Add(BitmapFrame.Create(bitmap));
                using (var f = File.Create(path)) png.Save(f);
                Window.Close();
            }));
        };
        timer.Start();
    }
}

static class Program
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);

    [STAThread]
    static void Main(string[] args)
    {
        var snapshot = args.Length >= 2 && args[0] == "--snapshot";
        bool first;
        using (new Mutex(true, "taskherd-app", out first))
        {
            if (!first && !snapshot)
            {
                var open = FindWindow(null, "taskherd");
                if (IsIconic(open)) ShowWindow(open, 9);
                SetForegroundWindow(open);
                return;
            }
            var main = new MainWindow();
            if (snapshot) main.Snapshot(Path.GetFullPath(args[1]), args.Length > 2 ? args[2] : "", args.Length > 3 ? double.Parse(args[3], CultureInfo.InvariantCulture) : 3);
            new Application().Run(main.Window);
        }
    }
}
