using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Forms = System.Windows.Forms;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shell;
using System.Xml;
using System.Xml.Linq;
using System.Windows.Threading;

namespace Famical.Windows
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            bool startHidden = Array.Exists(args, arg => string.Equals(arg, "--tray", StringComparison.OrdinalIgnoreCase));
            using (var openRequest = new EventWaitHandle(false, EventResetMode.AutoReset,
                @"Local\Famical.Windows.OpenCalendar", out bool firstInstance))
            {
                if (!firstInstance)
                {
                    if (!startHidden)
                        openRequest.Set();
                    return;
                }

                var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
                var calendar = new CalendarWindow();
                app.MainWindow = calendar;
                app.SessionEnding += (_, __) => calendar.AllowExit();
                var listener = ThreadPool.RegisterWaitForSingleObject(openRequest,
                    (_, __) => app.Dispatcher.BeginInvoke(new Action(calendar.OpenCalendar)), null, Timeout.Infinite, false);
                try
                {
                    if (!startHidden)
                        calendar.Show();
                    app.Run();
                }
                finally
                {
                    listener.Unregister(null);
                }
            }
        }
    }

    internal sealed class CalendarWindow : Window
    {
        private const string DefaultServer = "https://famical.ymsh.synology.me/";
        private readonly string dataDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Famical");
        private readonly Uri server;
        private readonly Forms.NotifyIcon tray;
        private readonly Forms.ContextMenuStrip trayMenu;
        private readonly System.Drawing.Icon trayIcon;
        private bool closed, exiting;
        private bool remindersEnabled = true;
        private bool teamCEnabled = true;
        private bool autoUpdateEnabled = true;
        private readonly NativeStore store;
        private readonly EventReminders reminders;
        private readonly AutoUpdater updater;
        private readonly DispatcherTimer syncTimer = new DispatcherTimer { Interval = TimeSpan.FromMinutes(1) };
        private readonly DispatcherTimer reminderTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        private readonly DispatcherTimer updateStartupTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        private readonly DispatcherTimer updateTimer = new DispatcherTimer { Interval = TimeSpan.FromHours(6) };
        private WindowState lastVisibleState = WindowState.Normal;
        private readonly DispatcherTimer settingsTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(400) };

        public CalendarWindow()
        {
            Title = "달력";
            ShowInTaskbar = false;
            Background = Brushes.Transparent;
            Foreground = Brushes.White;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            MinWidth = 370;
            MinHeight = 320;
            ResizeMode = ResizeMode.CanResizeWithGrip;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Width = Math.Min(1080, SystemParameters.WorkArea.Width);
            Height = Math.Min(780, SystemParameters.WorkArea.Height);
            server = RestoreSettings();
            store = new NativeStore(server, dataDir);
            reminders = new EventReminders(dataDir);
            updater = new AutoUpdater(dataDir);

            WindowChrome.SetWindowChrome(this, new WindowChrome
            {
                CaptionHeight = 0,
                ResizeBorderThickness = new Thickness(6),
                GlassFrameThickness = new Thickness(0),
                CornerRadius = new CornerRadius(12)
            });

            var panel = new DockPanel { Margin = new Thickness(9) };
            var bar = new DockPanel { Margin = new Thickness(3, 1, 3, 5) };
            DockPanel.SetDock(bar, Dock.Top);
            panel.Children.Add(bar);
            var controls = new StackPanel { Orientation = Orientation.Horizontal };
            DockPanel.SetDock(controls, Dock.Right);
            bar.Children.Add(controls);
            controls.Children.Add(new TextBlock { Text = "투명도", VerticalAlignment = VerticalAlignment.Center });
            var transparency = new Slider
            {
                Width = 70,
                Minimum = 0,
                Maximum = 60,
                Value = (1 - Opacity) * 100,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(6, 0, 7, 0),
                ToolTip = "창 투명도 (0~60%)",
                SmallChange = 5
            };
            System.Windows.Automation.AutomationProperties.SetName(transparency, "창 투명도");
            transparency.ValueChanged += (_, e) => Opacity = 1 - e.NewValue / 100;
            controls.Children.Add(transparency);
            AddButton(controls, "↻", "다시 연결", Navigate);
            AddButton(controls, "−", "트레이로 숨기기", Hide);
            AddButton(controls, "□", "최대화 또는 복원", ToggleMaximize);
            AddButton(controls, "×", "트레이로 숨기기", Hide);
            var title = new Border
            {
                Background = Brushes.Transparent,
                Child = new TextBlock
                {
                    Text = "달력",
                    FontWeight = FontWeights.SemiBold,
                    VerticalAlignment = VerticalAlignment.Center
                }
            };
            title.MouseLeftButtonDown += (_, e) =>
            {
                if (e.ClickCount == 2)
                    ToggleMaximize();
                else if (e.LeftButton == MouseButtonState.Pressed)
                    DragMove();
            };
            bar.Children.Add(title);
            panel.Children.Add(new CalendarView(store, () => teamCEnabled, enabled =>
            {
                teamCEnabled = enabled;
                SaveSettings();
            }, () => CheckForUpdates(true)));
            var surface = new Border
            {
                CornerRadius = new CornerRadius(12),
                Background = new SolidColorBrush(Color.FromRgb(15, 35, 51)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(58, 83, 104)),
                BorderThickness = new Thickness(1),
                Child = panel
            };
            Content = surface;
            trayMenu = new Forms.ContextMenuStrip();
            trayMenu.Items.Add("달력 열기", null, (_, __) => OpenCalendar());
            var reminderItem = new Forms.ToolStripMenuItem("일정 30분 전 알림")
            {
                Checked = remindersEnabled,
                CheckOnClick = true
            };
            reminderItem.CheckedChanged += (_, __) =>
            {
                remindersEnabled = reminderItem.Checked;
                SaveSettings();
                if (remindersEnabled) CheckReminders();
            };
            trayMenu.Items.Add(reminderItem);
            var autoUpdateItem = new Forms.ToolStripMenuItem("자동 업데이트")
            {
                Checked = autoUpdateEnabled,
                CheckOnClick = true
            };
            autoUpdateItem.CheckedChanged += (_, __) =>
            {
                autoUpdateEnabled = autoUpdateItem.Checked;
                SaveSettings();
                if (autoUpdateEnabled) CheckForUpdates(false);
            };
            trayMenu.Items.Add(autoUpdateItem);
            trayMenu.Items.Add("업데이트 확인", null, (_, __) => CheckForUpdates(true));
            trayMenu.Items.Add("종료", null, (_, __) => { AllowExit(); Application.Current.Shutdown(); });
            trayIcon = System.Drawing.Icon.ExtractAssociatedIcon(typeof(Program).Assembly.Location);
            tray = new Forms.NotifyIcon
            {
                Icon = trayIcon,
                Text = "달력 " + AutoUpdater.CurrentVersionText,
                ContextMenuStrip = trayMenu,
                Visible = true
            };
            tray.MouseClick += (_, e) => { if (e.Button == Forms.MouseButtons.Left) OpenCalendar(); };
            tray.BalloonTipClicked += (_, __) => OpenCalendar();
            store.Changed += () => Dispatcher.BeginInvoke(new Action(CheckReminders));
            syncTimer.Tick += (_, __) => Navigate();
            syncTimer.Start();
            reminderTimer.Tick += (_, __) => CheckReminders();
            reminderTimer.Start();
            updateStartupTimer.Tick += (_, __) =>
            {
                updateStartupTimer.Stop();
                if (autoUpdateEnabled) CheckForUpdates(false);
            };
            updateStartupTimer.Start();
            updateTimer.Tick += (_, __) => { if (autoUpdateEnabled) CheckForUpdates(false); };
            updateTimer.Start();
            Navigate();
            CheckReminders();
            settingsTimer.Tick += (_, __) => { settingsTimer.Stop(); SaveSettings(); };
            LocationChanged += (_, __) => QueueSaveSettings();
            SizeChanged += (_, __) => QueueSaveSettings();
            IsVisibleChanged += (_, __) => { if (!IsVisible) SaveSettings(); };
            transparency.ValueChanged += (_, __) => QueueSaveSettings();
            StateChanged += (_, __) =>
            {
                if (WindowState == WindowState.Minimized)
                    Hide();
                else
                    lastVisibleState = WindowState;
                QueueSaveSettings();
            };
            Closed += (_, __) =>
            {
                closed = true;
                tray.Visible = false;
                tray.Dispose();
                trayMenu.Dispose();
                trayIcon.Dispose();
                settingsTimer.Stop();
                syncTimer.Stop();
                reminderTimer.Stop();
                updateStartupTimer.Stop();
                updateTimer.Stop();
                updater.Dispose();
                store.Dispose();
            };
        }

        private const int ExtendedStyleIndex = -20;
        private const int ToolWindowStyle = 0x00000080;
        private const int AppWindowStyle = 0x00040000;

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr window, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
        private static extern int SetWindowLong(IntPtr window, int index, int value);

        protected override void OnSourceInitialized(EventArgs e)
        {
            base.OnSourceInitialized(e);
            // ShowInTaskbar alone still allows Alt+Tab to list a visible borderless window.
            ExcludeFromSwitcher(this);
        }

        internal static void ExcludeFromSwitcher(Window window)
        {
            var handle = new WindowInteropHelper(window).Handle;
            int style = GetWindowLong(handle, ExtendedStyleIndex);
            SetWindowLong(handle, ExtendedStyleIndex, (style | ToolWindowStyle) & ~AppWindowStyle);
        }

        internal void AllowExit()
        {
            SaveSettings();
            exiting = true;
        }

        private void QueueSaveSettings()
        {
            if (!IsLoaded || closed) return;
            settingsTimer.Stop();
            settingsTimer.Start();
        }

        internal void OpenCalendar()
        {
            if (closed || exiting)
                return;
            if (WindowState == WindowState.Minimized)
                WindowState = lastVisibleState;
            Show();
            Activate();
        }

        protected override void OnClosing(CancelEventArgs e)
        {
            SaveSettings();
            base.OnClosing(e);
            if (exiting)
                return;
            e.Cancel = true;
            Dispatcher.BeginInvoke(new Action(() => { if (!closed && !exiting) Hide(); }));
        }

        private static void AddButton(Panel panel, string text, string name, Action action)
        {
            var button = new Button
            {
                Content = text,
                ToolTip = name,
                Width = 31,
                Height = 26,
                Foreground = Brushes.White,
                Background = new SolidColorBrush(Color.FromRgb(31, 65, 86)),
                BorderThickness = new Thickness(0),
                Margin = new Thickness(1)
            };
            System.Windows.Automation.AutomationProperties.SetName(button, name);
            CalendarView.RoundButton(button);
            button.Click += (_, __) => action();
            panel.Children.Add(button);
        }

        private void ToggleMaximize() => WindowState =
            WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

        private async void Navigate() => await store.Sync();

        private void CheckReminders()
        {
            if (!remindersEnabled || closed || exiting)
                return;
            try
            {
                var view = store.View();
                if (view.user == null)
                    return;
                var due = reminders.CollectDue(store.Items(view).Values, DateTime.Now);
                if (due.Count == 0)
                    return;
                if (due.Count == 1)
                {
                    var item = due[0];
                    tray.ShowBalloonTip(8000, $"{item.Clock} 일정 (30분 전)", $"{item.CategoryPrefix}{item.Title}", Forms.ToolTipIcon.Info);
                }
                else
                {
                    var lines = new System.Text.StringBuilder();
                    foreach (var item in due)
                    {
                        if (lines.Length > 0) lines.Append('\n');
                        lines.Append(item.Clock).Append(' ').Append(item.CategoryPrefix).Append(item.Title);
                    }
                    string text = lines.Length > 250 ? lines.ToString(0, 247) + "..." : lines.ToString();
                    tray.ShowBalloonTip(8000, $"30분 후 일정 {due.Count}건", text, Forms.ToolTipIcon.Info);
                }
            }
            catch
            {
            }
        }

        private async void CheckForUpdates(bool manual)
        {
            if (closed || exiting)
                return;
            if (!manual && !autoUpdateEnabled)
                return;
            var result = await updater.CheckAndStageAsync();
            if (closed || exiting)
                return;
            switch (result.Status)
            {
                case UpdateStatus.UpToDate:
                case UpdateStatus.Busy:
                    if (manual)
                        tray.ShowBalloonTip(5000, "달력 업데이트", result.Message, Forms.ToolTipIcon.Info);
                    break;
                case UpdateStatus.Failed:
                    if (manual)
                        tray.ShowBalloonTip(7000, "달력 업데이트 실패", result.Message, Forms.ToolTipIcon.Warning);
                    break;
                case UpdateStatus.ReadyToApply:
                    if (!manual && Application.Current != null && Application.Current.Windows.Count > 1)
                    {
                        // Avoid restarting while a modal dialog (event editor/settings) is open; retry shortly.
                        updateStartupTimer.Interval = TimeSpan.FromMinutes(2);
                        updateStartupTimer.Start();
                        return;
                    }
                    try
                    {
                        tray.ShowBalloonTip(5000, $"달력 v{result.RemoteVersion} 업데이트", "새 버전을 적용하고 다시 시작합니다.", Forms.ToolTipIcon.Info);
                        updater.LaunchApplyHelper(result.StagingDir, !IsVisible);
                        AllowExit();
                        Application.Current.Shutdown();
                    }
                    catch (Exception ex)
                    {
                        if (manual)
                            tray.ShowBalloonTip(7000, "달력 업데이트 실패", ex.Message, Forms.ToolTipIcon.Warning);
                    }
                    break;
            }
        }

        private Uri RestoreSettings()
        {
            try
            {
                var settings = XElement.Load(Path.Combine(dataDir, "window.xml"));
                Width = Clamp((double?)settings.Attribute("width") ?? Width, MinWidth, SystemParameters.VirtualScreenWidth);
                Height = Clamp((double?)settings.Attribute("height") ?? Height, MinHeight, SystemParameters.VirtualScreenHeight);
                Opacity = Clamp((double?)settings.Attribute("opacity") ?? 1, 0.4, 1);
                remindersEnabled = (bool?)settings.Attribute("reminders") ?? true;
                teamCEnabled = (bool?)settings.Attribute("teamC") ?? true;
                autoUpdateEnabled = (bool?)settings.Attribute("autoUpdate") ?? true;
                double left = (double?)settings.Attribute("left") ?? double.NaN;
                double top = (double?)settings.Attribute("top") ?? double.NaN;
                if (!double.IsNaN(left) && !double.IsInfinity(left) &&
                    !double.IsNaN(top) && !double.IsInfinity(top))
                {
                    WindowStartupLocation = WindowStartupLocation.Manual;
                    Left = Clamp(left, SystemParameters.VirtualScreenLeft,
                        SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth - Width);
                    Top = Clamp(top, SystemParameters.VirtualScreenTop,
                        SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight - Height);
                }
                if ((string)settings.Attribute("state") == "Maximized")
                    WindowState = lastVisibleState = WindowState.Maximized;
                if (Uri.TryCreate((string)settings.Attribute("server"), UriKind.Absolute, out var uri) &&
                    uri.Scheme == Uri.UriSchemeHttps && uri.UserInfo == "" && uri.PathAndQuery == "/" && uri.Fragment == "")
                    return uri;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException ||
                                          ex is XmlException || ex is FormatException || ex is OverflowException)
            {
            }
            return new Uri(DefaultServer);
        }

        private static double Clamp(double number, double min, double max) =>
            double.IsNaN(number) ? min : Math.Max(min, Math.Min(max, number));

        private void SaveSettings()
        {
            try
            {
                if (!IsLoaded) return;
                var bounds = WindowState == WindowState.Normal
                    ? new Rect(Left, Top, ActualWidth, ActualHeight) : RestoreBounds;
                if (bounds.IsEmpty || bounds.Width <= 0 || bounds.Height <= 0)
                    return;
                Directory.CreateDirectory(dataDir);
                new XElement("window", new XAttribute("server", server.AbsoluteUri),
                    new XAttribute("width", bounds.Width), new XAttribute("height", bounds.Height),
                    new XAttribute("left", bounds.Left), new XAttribute("top", bounds.Top),
                    new XAttribute("state", lastVisibleState.ToString()),
                    new XAttribute("opacity", Opacity),
                    new XAttribute("reminders", remindersEnabled),
                    new XAttribute("teamC", teamCEnabled),
                    new XAttribute("autoUpdate", autoUpdateEnabled)).Save(Path.Combine(dataDir, "window.xml"));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
