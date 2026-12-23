// taskflock desktop app. Built with the C# 5 compiler that ships with Windows, so no newer syntax.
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
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

[assembly: AssemblyTitle("taskflock")]
[assembly: AssemblyProduct("taskflock")]
[assembly: AssemblyVersion("0.1.0.0")]

static class Text
{
    public static bool Chinese;

    static readonly Dictionary<string, string[]> All = new Dictionary<string, string[]> {
        { "pending", new[] { "Not started", "未开始" } }, { "queued", new[] { "Waiting", "等待中" } },
        { "running", new[] { "Running", "在跑" } }, { "done", new[] { "Done", "做完" } },
        { "blocked", new[] { "Needs you", "等你决定" } }, { "stalled", new[] { "Quiet", "没动静" } },
        { "failed", new[] { "Failed", "失败" } }, { "cancelled", new[] { "Stopped", "已停止" } },
        { "nRunning", new[] { "running", "在跑" } },
        { "nStuck", new[] { "stuck", "卡住" } }, { "nWaiting", new[] { "waiting", "等待" } }, { "nStopped", new[] { "stopped", "已停止" } },
        { "hint", new[] { "Reply or ask for a change…", "回复，或说要改什么…" } }, { "send", new[] { "Send", "发送" } },
        { "stop", new[] { "Stop this task", "停止这个任务" } }, { "stopAll", new[] { "Stop all", "全部停止" } },
        { "start", new[] { "Start", "开始" } }, { "open", new[] { "Open group file…", "打开任务组文件…" } },
        { "session", new[] { "session", "会话" } }, { "runs", new[] { "runs", "运行次数" } },
        { "allDone", new[] { "All done", "全部做完" } }, { "emptyTitle", new[] { "Nothing here yet", "还没有任务" } },
        { "loading", new[] { "Connecting…", "正在连接…" } },
        { "lost", new[] { "The connection to taskflock was lost. Trying again…", "和 taskflock 的连接断了，正在重试…" } },
        { "noNode", new[] { "Node.js was not found. Install Node.js 24 or later.", "找不到 Node.js，请安装 24 或以上版本。" } },
        { "noBuild", new[] { "taskflock is not built. Run \"npm run build\" first.", "taskflock 还没构建，请先运行 npm run build。" } },
        { "pin", new[] { "Keep on top", "置顶" } }, { "close", new[] { "Close (tasks keep running)", "关闭（任务会继续跑）" } },
        { "more", new[] { "More", "更多" } }, { "fold", new[] { "Show or hide the list", "展开或收起" } }, { "lang", new[] { "中文", "English" } },
        { "hide", new[] { "Hide this group", "隐藏这个任务组" } }, { "hideDone", new[] { "Hide all finished", "隐藏所有做完的" } },
        { "hidden", new[] { "Show a hidden one", "恢复隐藏的" } }, { "remove", new[] { "Delete this group…", "删除这个任务组…" } },
        { "removeAsk", new[] {
            "Delete \"{0}\"?\n\nIts record, logs and work folders are deleted, and its sessions can no longer be resumed from here. The code stays on its git branches.",
            "删除“{0}”？\n\n会删掉它的记录、日志和工作文件夹，之后不能再从这里恢复这些会话。代码仍保留在 git 分支里。" } },
        { "filter", new[] { "Group file", "任务组文件" } },
        { "groups", new[] { "{0} groups", "{0} 个任务组" } }, { "moreGroups", new[] { "{0} more…", "还有 {0} 个…" } }
    };

    static readonly Dictionary<string, string> Activity = new Dictionary<string, string> {
        { "preparing", "准备中" }, { "started", "已启动" }, { "thinking", "思考中" }, { "reporting", "正在总结" }, { "stopping", "正在停止" },
        { "waiting for a free slot", "等空位" }
    };

    public static string Get(string key) { return All[key][Chinese ? 1 : 0]; }

    /// <summary>Translates taskflock's own phrases. What an agent wrote is left as it is.</summary>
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
    static readonly Dictionary<string, Brush> OnDark = new Dictionary<string, Brush> {
        { "pending", Paint("#9AA3B2") }, { "queued", Paint("#9AA3B2") }, { "running", Paint("#7C9CFF") }, { "done", Paint("#5FD38D") },
        { "blocked", Paint("#F0B45A") }, { "stalled", Paint("#F0B45A") }, { "failed", Paint("#FF7B72") }, { "cancelled", Paint("#9AA3B2") }
    };
    static readonly Dictionary<string, Brush> OnLight = new Dictionary<string, Brush> {
        { "pending", Paint("#6B7480") }, { "queued", Paint("#6B7480") }, { "running", Paint("#2F55E0") }, { "done", Paint("#14804A") },
        { "blocked", Paint("#A85500") }, { "stalled", Paint("#A85500") }, { "failed", Paint("#C62A20") }, { "cancelled", Paint("#6B7480") }
    };
    public static bool Light;

    public static Brush ColorOf(string state) { return (Light ? OnLight : OnDark)[state]; }

    public event PropertyChangedEventHandler PropertyChanged;
    bool expanded;
    string message = "";
    string detail = "", state = "pending", session = "", commit = "";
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
        runs = Convert.ToInt32(t["runs"]);
        Refresh();
    }

    public void Refresh() { Changed(""); } // an empty name means every property

    public bool Expanded { get { return expanded; } set { expanded = value; Changed("Expanded"); } }
    public string Message { get { return message; } set { message = value; Changed("Message"); Changed("NoMessage"); } }
    public bool NoMessage { get { return message.Length == 0; } }
    public bool HasDetail { get { return Detail.Length > 0; } }
    public bool Running { get { return state == "running"; } }
    public bool Stuck { get { return state == "blocked" || state == "failed" || state == "stalled"; } }
    public bool Active { get { return state == "running" || state == "stalled"; } }
    public bool CanStop { get { return state == "running" || state == "stalled" || state == "queued"; } }
    public bool CanResume { get { return !CanStop && state != "pending"; } }
    public string StateText { get { return Text.Get(state); } }
    public string Spoken { get { return Key + " " + Title + ", " + StateText; } }
    public Brush Color { get { return ColorOf(state); } }
    public string Hint { get { return Text.Get("hint"); } }
    public string SendText { get { return Text.Get("send"); } }
    public string StopText { get { return Text.Get("stop"); } }
    public string Facts
    {
        get
        {
            var parts = new List<string> { Key };
            if (session.Length > 0) parts.Add(Text.Get("session") + " " + session.Substring(0, 8));
            if (commit.Length > 0) parts.Add("commit " + commit.Substring(0, 7));
            if (runs > 1) parts.Add(Text.Get("runs") + " " + runs);
            return string.Join(" · ", parts);
        }
    }

    void Changed(string name)
    {
        var h = PropertyChanged;
        if (h != null) h(this, new PropertyChangedEventArgs(name));
    }

    public static Brush Paint(string hex)
    {
        var b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        b.Freeze();
        return b;
    }
}

/// <summary>One of the groups that are not shown, as a row that switches to it.</summary>
sealed class GroupItem
{
    readonly string state;

    public string Id { get; private set; }
    public string Name { get; private set; }
    public string Progress { get; private set; }
    public bool Active { get { return state == "blocked" || state == "running"; } }
    public Brush Color { get { return TaskItem.ColorOf(state); } }
    public string Spoken { get { return Name + ", " + Progress + ", " + Text.Get(state); } }

    public GroupItem(IDictionary<string, object> group)
    {
        var counts = (IDictionary<string, object>)group["counts"];
        Func<string, int> n = k => Convert.ToInt32(counts[k]);
        Id = (string)group["id"];
        Name = (string)group["name"];
        Progress = n("done") + "/" + ((ArrayList)group["tasks"]).Count;
        state = n("stuck") > 0 ? "blocked" : n("running") > 0 ? "running" : n("waiting") > 0 ? "queued" : n("cancelled") > 0 ? "cancelled" : "done";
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
    readonly string languageFile, positionFile;
    List<IDictionary<string, object>> groups;
    List<IDictionary<string, object>> hidden = new List<IDictionary<string, object>>();
    string current, shown, others;
    const int MaxOthers = 4;
    string problem;
    readonly DispatcherTimer lookTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
    bool folded;
    Point? pressed;

    public MainWindow()
    {
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("MainWindow.xaml")) Window = (Window)XamlReader.Load(s);

        // The same choice as home() in src/core/config.ts, including the folder of the tool's earlier name.
        var user = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string now = Path.Combine(user, ".taskflock"), before = Path.Combine(user, ".taskherd");
        var home = Environment.GetEnvironmentVariable("TASKFLOCK_HOME")
            ?? (!Directory.Exists(now) && Directory.Exists(before) ? before : now);
        languageFile = Path.Combine(home, "app-language.txt");
        positionFile = Path.Combine(home, "app-position.txt");
        Text.Chinese = File.Exists(languageFile) ? File.ReadAllText(languageFile).Trim() == "zh" : CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        Place();

        Get<ItemsControl>("Tasks").ItemsSource = tasks;
        Get<ScrollViewer>("Scroll").MaxHeight = SystemParameters.WorkArea.Height * 0.6;
        Window.AddHandler(ButtonBase.ClickEvent, new RoutedEventHandler(Clicked));
        Window.PreviewKeyDown += SendWithEnter;
        Window.PreviewMouseLeftButtonDown += (s, e) => pressed = Inside<TextBoxBase>(e.OriginalSource) ? (Point?)null : e.GetPosition(Window);
        Window.PreviewMouseLeftButtonUp += (s, e) => pressed = null;
        Window.PreviewMouseMove += Drag;
        Window.MouseRightButtonUp += (s, e) => { if (!Inside<TextBoxBase>(e.OriginalSource)) OpenMenu(null); };
        Window.MouseEnter += (s, e) => Reveal();
        Window.MouseLeave += (s, e) => Reveal();
        Window.IsKeyboardFocusWithinChanged += (s, e) => Reveal();
        Window.Activated += (s, e) => Reveal();
        Window.Deactivated += (s, e) => Reveal();
        lookTimer.Tick += (s, e) => MatchBackdrop();
        lookTimer.Start();
        Window.ContentRendered += (s, e) => MatchBackdrop();
        Theme(false);
        toastTimer.Tick += (s, e) => { toastTimer.Stop(); Get<TextBlock>("Toast").Visibility = Visibility.Collapsed; };
        feed = new Feed(Received, key => { problem = key; if (key == "lost") Toast(Text.Get(key)); Render(); });
        Window.Closed += (s, e) => { feed.Stop(); Save(positionFile, string.Format(CultureInfo.InvariantCulture, "{0} {1}", Window.Left, Window.Top)); };
        Render();
        feed.Start();
    }

    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Edges rect);
    [StructLayout(LayoutKind.Sequential)] struct Edges { public int Left, Top, Right, Bottom; }

    /// <summary>
    /// Picks light or dark text from the brightness of the screen just beside the window.
    /// Only the average is used; the pixels are dropped at once.
    /// </summary>
    void MatchBackdrop()
    {
        Edges w;
        if (!GetWindowRect(new WindowInteropHelper(Window).Handle, out w) || w.Bottom <= w.Top) return;
        double sum = 0;
        var count = 0;
        using (var strip = new System.Drawing.Bitmap(4, w.Bottom - w.Top))
        using (var g = System.Drawing.Graphics.FromImage(strip))
            foreach (var x in new[] { w.Left - 6, w.Right + 2 })
            {
                if (!System.Windows.Forms.SystemInformation.VirtualScreen.Contains(x, w.Top)) continue;
                try { g.CopyFromScreen(x, w.Top, 0, 0, strip.Size); }
                catch (Win32Exception) { return; } // locked screen or a permission prompt
                for (var y = 0; y < strip.Height; y += 6) { sum += strip.GetPixel(1, y).GetBrightness(); count++; }
            }
        if (count == 0) return;
        // Two thresholds, so a mid-tone background does not make it flicker.
        var light = sum / count > (TaskItem.Light ? 0.5 : 0.62);
        if (light != TaskItem.Light) Theme(light);
    }

    public void Theme(bool light)
    {
        TaskItem.Light = light;
        Window.Resources["Ink"] = TaskItem.Paint(light ? "#14171C" : "#FFFFFF");
        Window.Resources["Soft"] = TaskItem.Paint(light ? "#3C4350" : "#D5DAE3");
        Window.Resources["Danger"] = TaskItem.Paint(light ? "#C62A20" : "#FF9C94");
        Window.Resources["Track"] = TaskItem.Paint(light ? "#40000000" : "#66FFFFFF");
        Get<Border>("Back").Background = TaskItem.Paint(light ? "#FAFBFD" : "#14171C");
        Get<System.Windows.Shapes.Path>("Ring").Stroke = TaskItem.ColorOf("done");
        Get<System.Windows.Shapes.Ellipse>("Badge").Fill = TaskItem.ColorOf("blocked");
        var glow = light ? Colors.White : Colors.Black;
        Get<StackPanel>("Edge").Effect = new DropShadowEffect { ShadowDepth = 0, BlurRadius = 4, Color = glow };
        Get<Grid>("Glow").Effect = new DropShadowEffect { ShadowDepth = 0, BlurRadius = 9, Color = glow };
        foreach (var t in tasks) t.Refresh();
        Get<ItemsControl>("Groups").Items.Refresh();
    }

    /// <summary>While in use, shows the buttons and a soft backing. Otherwise nothing but the content.</summary>
    void Reveal()
    {
        var typing = Window.IsActive && Keyboard.FocusedElement is TextBox;
        Get<Border>("Back").BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(Window.IsMouseOver || typing ? 0.9 : 0, TimeSpan.FromMilliseconds(140)));
        Get<StackPanel>("Tools").Opacity = Window.IsMouseOver || Get<StackPanel>("Tools").IsKeyboardFocusWithin ? 1 : 0;
    }

    T Get<T>(string name) where T : class { return (T)Window.FindName(name); }

    /// <summary>Where it was last time, or the top right corner. Never off screen.</summary>
    void Place()
    {
        double x, y;
        var saved = File.Exists(positionFile) ? File.ReadAllText(positionFile).Split(' ') : new string[0];
        if (saved.Length != 2 || !double.TryParse(saved[0], NumberStyles.Float, CultureInfo.InvariantCulture, out x)
            || !double.TryParse(saved[1], NumberStyles.Float, CultureInfo.InvariantCulture, out y))
        {
            x = SystemParameters.WorkArea.Right - 330;
            y = SystemParameters.WorkArea.Top + 24;
        }
        double left = SystemParameters.VirtualScreenLeft, top = SystemParameters.VirtualScreenTop;
        Window.Left = Math.Max(left, Math.Min(x, left + SystemParameters.VirtualScreenWidth - 80));
        Window.Top = Math.Max(top, Math.Min(y, top + SystemParameters.VirtualScreenHeight - 80));
    }

    static void Save(string file, string text)
    {
        try { File.WriteAllText(file, text); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    static bool Inside<T>(object source) where T : DependencyObject
    {
        for (var d = source as DependencyObject; d != null; d = d is Visual ? VisualTreeHelper.GetParent(d) : LogicalTreeHelper.GetParent(d))
            if (d is T) return true;
        return false;
    }

    /// <summary>A press that moves is a drag, even on a button; one that stays is a click.</summary>
    void Drag(object sender, MouseEventArgs e)
    {
        if (pressed == null || e.LeftButton != MouseButtonState.Pressed || (e.GetPosition(Window) - pressed.Value).Length < 5) return;
        pressed = null;
        Mouse.Capture(null);
        Window.DragMove();
    }

    void Received(IDictionary<string, object> m)
    {
        problem = null;
        switch ((string)m["type"])
        {
            case "status":
                groups = ((ArrayList)m["groups"]).Cast<IDictionary<string, object>>().ToList();
                hidden = ((ArrayList)m["hidden"]).Cast<IDictionary<string, object>>().ToList();
                Render();
                break;
            case "opened": // arrives just before the status that contains the new group
                current = (string)m["groupId"];
                break;
            case "error":
                Toast((string)m["message"]);
                break;
        }
    }

    void Toast(string text)
    {
        Get<TextBlock>("Toast").Text = text;
        Get<TextBlock>("Toast").Visibility = Visibility.Visible;
        toastTimer.Stop();
        toastTimer.Start();
    }

    int Index { get { return Math.Max(0, groups.FindIndex(e => (string)e["id"] == current)); } }

    static Visibility If(bool visible) { return visible ? Visibility.Visible : Visibility.Collapsed; }

    void Label(string control, string text)
    {
        Get<Button>(control).ToolTip = Text.Get(text);
        System.Windows.Automation.AutomationProperties.SetName(Get<Button>(control), Text.Get(text));
    }

    void Render()
    {
        Label("More", "more");
        Label("Close", "close");
        Label("RingButton", "fold");
        Get<Button>("Open").Content = Text.Get("open");
        Get<Button>("Start").Content = Text.Get("start");
        Get<Grid>("Head").Visibility = Get<StackPanel>("Body").Visibility = If(!folded);

        var any = groups != null && groups.Count > 0;
        Get<Button>("Open").Visibility = If(groups != null && !any);
        if (!any)
        {
            tasks.Clear();
            Get<StackPanel>("Others").Visibility = Visibility.Collapsed;
            Get<TextBlock>("GroupName").Text = "taskflock";
            var counts0 = Get<TextBlock>("Counts");
            counts0.Text = Text.Get(problem == "noNode" || problem == "noBuild" ? problem : groups == null ? "loading" : "emptyTitle");
            counts0.ToolTip = counts0.Text;
            Get<TextBlock>("RingText").Text = "";
            Get<System.Windows.Shapes.Path>("Ring").Data = null;
            Get<System.Windows.Shapes.Ellipse>("Badge").Visibility = Get<Button>("Start").Visibility = Visibility.Collapsed;
            return;
        }

        var group = groups[Index];
        current = (string)group["id"];
        var rows = ((ArrayList)group["tasks"]).Cast<IDictionary<string, object>>().ToList();
        // Two groups can use the same keys, so the keys alone do not tell them apart.
        if (shown != current || !rows.Select(r => (string)r["key"]).SequenceEqual(tasks.Select(t => t.Key)))
        {
            tasks.Clear();
            foreach (var r in rows) tasks.Add(new TaskItem((string)r["key"], (string)r["title"]));
        }
        shown = current;
        // Items are updated in place, so open rows and half-written replies survive.
        for (var i = 0; i < rows.Count; i++) tasks[i].Update(rows[i]);

        var counts = (IDictionary<string, object>)group["counts"];
        Func<string, int> n = k => Convert.ToInt32(counts[k]);
        var parts = new List<string>();
        foreach (var c in new[] { new[] { "running", "nRunning" }, new[] { "stuck", "nStuck" }, new[] { "waiting", "nWaiting" }, new[] { "cancelled", "nStopped" } })
            if (n(c[0]) > 0) parts.Add(n(c[0]) + " " + Text.Get(c[1]));
        if (parts.Count == 0) parts.Add(Text.Get("allDone"));
        Get<TextBlock>("GroupName").Text = (string)group["name"];
        Get<TextBlock>("Counts").Text = string.Join(" · ", parts);
        Get<TextBlock>("Counts").ToolTip = null;
        Get<TextBlock>("RingText").Text = n("done") + "/" + rows.Count;
        Get<System.Windows.Shapes.Path>("Ring").Data = Arc((double)n("done") / rows.Count);
        Get<System.Windows.Shapes.Ellipse>("Badge").Visibility = If(folded && n("stuck") > 0);
        Get<Button>("Start").Visibility = If(rows.Any(r => (string)r["state"] == "pending"));
        RenderOthers();
    }

    /// <summary>Lists the other groups, those that are stuck or running first. The menu has the rest.</summary>
    void RenderOthers()
    {
        var all = groups.Where(e => (string)e["id"] != current).Select(e => new GroupItem(e)).OrderBy(e => e.Active ? 0 : 1).ToList();
        Get<StackPanel>("Others").Visibility = If(all.Count > 0);
        Get<TextBlock>("GroupCount").Text = string.Format(Text.Get("groups"), groups.Count);
        Get<Button>("MoreGroups").Content = string.Format(Text.Get("moreGroups"), all.Count - MaxOthers);
        Get<Button>("MoreGroups").Visibility = If(all.Count > MaxOthers);
        // Replaced only when something changed, so a status update does not interrupt a click.
        var now = string.Join("\n", all.Select(e => e.Id + e.Spoken));
        if (now == others) return;
        others = now;
        Get<ItemsControl>("Groups").ItemsSource = all.Take(MaxOthers).ToList();
    }

    void Switch(string id)
    {
        current = id;
        Render();
        Get<ScrollViewer>("Scroll").ScrollToTop();
    }

    ContextMenu NewMenu(UIElement at, out Action<string, bool, Action> add)
    {
        var menu = new ContextMenu { Style = (Style)Window.FindResource(typeof(ContextMenu)), PlacementTarget = at ?? Window };
        menu.Placement = at == null ? PlacementMode.MousePoint : PlacementMode.Bottom;
        add = (text, on, act) => {
            // A TextBlock header keeps underscores in names from becoming shortcuts.
            var item = new MenuItem { Header = new TextBlock { Text = text, MaxWidth = 260, TextTrimming = TextTrimming.CharacterEllipsis }, IsChecked = on, Style = (Style)Window.FindResource(typeof(MenuItem)) };
            System.Windows.Automation.AutomationProperties.SetName(item, text);
            item.Click += (s, e) => act();
            menu.Items.Add(item);
        };
        return menu;
    }

    void OpenMenu(UIElement at)
    {
        Action<string, bool, Action> add;
        var menu = NewMenu(at, out add);
        if (groups != null && groups.Count > 1)
        {
            foreach (var e in groups.Take(12))
            {
                var id = (string)e["id"];
                add((string)e["name"], id == current, () => Switch(id));
            }
            menu.Items.Add(new Separator { Style = (Style)Window.FindResource(MenuItem.SeparatorStyleKey) });
        }
        add(Text.Get("open"), false, OpenFile);
        if (tasks.Any(t => t.CanStop)) add(Text.Get("stopAll"), false, () => feed.Send(new { action = "cancel", groupId = current }));
        Action line = () => menu.Items.Add(new Separator { Style = (Style)Window.FindResource(MenuItem.SeparatorStyleKey) });
        if (groups != null && groups.Count > 0)
        {
            line();
            // The two that taskflock would refuse while something runs are left out then.
            if (!tasks.Any(t => t.Active))
            {
                add(Text.Get("hide"), false, () => feed.Send(new { action = "hide", groupId = current }));
                add(Text.Get("remove"), false, Remove);
            }
            if (groups.Any(Finished)) add(Text.Get("hideDone"), false, () => feed.Send(new { action = "hideDone" }));
        }
        if (hidden.Count > 0) add(Text.Get("hidden") + " (" + hidden.Count + ")", false, () => OpenHidden(at));
        line();
        add(Text.Get("pin"), Window.Topmost, () => Window.Topmost = !Window.Topmost);
        add(Text.Get("lang"), false, () => { Text.Chinese = !Text.Chinese; Save(languageFile, Text.Chinese ? "zh" : "en"); Render(); });
        add(Text.Get("close"), false, Window.Close);
        menu.IsOpen = true;
    }

    static bool Finished(IDictionary<string, object> group)
    {
        return ((ArrayList)group["tasks"]).Cast<IDictionary<string, object>>().All(t => (string)t["state"] == "done");
    }

    void Remove()
    {
        var id = current;
        var name = (string)groups[Index]["name"];
        if (MessageBox.Show(Window, string.Format(Text.Get("removeAsk"), name), "taskflock", MessageBoxButton.OKCancel, MessageBoxImage.Warning, MessageBoxResult.Cancel) == MessageBoxResult.OK)
            feed.Send(new { action = "remove", groupId = id });
    }

    void OpenHidden(UIElement at)
    {
        Action<string, bool, Action> add;
        var menu = NewMenu(at, out add);
        foreach (var e in hidden.Take(20))
        {
            var id = (string)e["id"];
            add((string)e["name"], false, () => feed.Send(new { action = "unhide", groupId = id }));
        }
        menu.IsOpen = true;
    }

    void OpenFile()
    {
        var dialog = new Microsoft.Win32.OpenFileDialog { Filter = Text.Get("filter") + " (*.json)|*.json" };
        if (dialog.ShowDialog(Window) == true) feed.Send(new { action = "open", file = dialog.FileName });
    }

    static Geometry Arc(double part)
    {
        const double c = 21, r = 19.5;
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
            case "more": OpenMenu(button); break;
            case "group": Switch(((GroupItem)button.DataContext).Id); break;
            case "fold": folded = !folded; Render(); break;
            case "open": OpenFile(); break;
            case "start": feed.Send(new { action = "start", groupId = current }); break;
            case "stop": feed.Send(new { action = "cancel", groupId = current, key = task.Key }); break;
            case "resume": Reply(task); break;
        }
    }

    void Reply(TaskItem task)
    {
        if (task.Message.Trim().Length == 0) return;
        feed.Send(new { action = "resume", groupId = current, key = task.Key, message = task.Message.Trim() });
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
    public void Snapshot(string path, string expand, string look)
    {
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        lookTimer.Stop();
        timer.Tick += (s, e) => {
            timer.Stop();
            foreach (var t in tasks) if (t.Key == expand) t.Expanded = true;
            Theme(look.StartsWith("light"));
            if (look.EndsWith("hover")) { Get<Border>("Back").BeginAnimation(UIElement.OpacityProperty, null); Get<Border>("Back").Opacity = 0.9; Get<StackPanel>("Tools").Opacity = 1; }
            if (expand == "fold") { folded = true; Render(); }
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

    [STAThread]
    static void Main(string[] args)
    {
        var snapshot = args.Length >= 2 && args[0] == "--snapshot";
        if (snapshot) args[1] = Path.GetFullPath(args[1]);
        // Windows looks for "node" in the current directory before PATH; make that our own folder.
        Environment.CurrentDirectory = AppDomain.CurrentDomain.BaseDirectory;
        bool first;
        using (new Mutex(true, "taskflock-app", out first))
        {
            if (!first && !snapshot)
            {
                SetForegroundWindow(FindWindow(null, "taskflock"));
                return;
            }
            var main = new MainWindow();
            if (snapshot) main.Snapshot(Path.GetFullPath(args[1]), args.Length > 2 ? args[2] : "", args.Length > 3 ? args[3] : "dark");
            new Application().Run(main.Window);
        }
    }
}
