using System;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;

namespace Famical.Windows
{
    internal sealed partial class CalendarView
    {
        private void PickRange(TextBox start, TextBox end, bool choosingEnd, bool lunar, bool leap)
        {
            var panel = Form();
            var picker = Dialog("", panel);
            picker.Owner = Window.GetWindow(start);
            picker.Width = 342;
            var wheels = new UniformGrid { Columns = 3 };
            panel.Children.Add(wheels);
            string[] units = { "년", "월", "일" };
            var values = new int[3];
            var captions = new TextBlock[3];
            int length = 0;
            string pendingStart = null;
            DateTime? ConvertDay(string stamp)
            {
                stamp = Almanac.Normalize(stamp ?? "");
                if (!Regex.IsMatch(stamp, @"^(19|20)[0-9]{2}-[0-9]{2}-[0-9]{2}$")) return null;
                try { return almanac.ConvertDate(stamp, lunar, leap); }
                catch (FormatException) { return null; }
            }
            DateTime? minimum = choosingEnd ? ConvertDay(start.Text) : null;
            bool Allowed(DateTime? date) => date.HasValue && (!minimum.HasValue ||
                (date >= minimum && date <= minimum.Value.AddDays(365)));
            string Stamp(int day) => string.Format(CultureInfo.InvariantCulture, "{0:D4}-{1:D2}-{2:D2}", values[0], values[1], day);
            int Clamp(int value, int low, int high) => Math.Max(low, Math.Min(high, value));
            void Step(int axis, int delta)
            {
                int min = axis == 0 ? 1900 : 1;
                int max = axis == 0 ? (lunar ? 2050 : 2099) : axis == 1 ? 12 : Math.Max(1, length);
                values[axis] = Clamp(values[axis] + delta, min, max);
                Refresh();
            }

            var grid = new UniformGrid { Columns = 7 };
            var message = new TextBlock { Text = "이 해와 달에는 선택할 날짜가 없습니다.", TextWrapping = TextWrapping.Wrap };
            Button accept = null;
            for (int i = 0; i < units.Length; i++)
            {
                int axis = i;
                var wheel = new StackPanel { Background = Brushes.Transparent, Margin = new Thickness(2) };
                var up = Button("▴", () => Step(axis, 1));
                up.ToolTip = units[i] + " 증가";
                var down = Button("▾", () => Step(axis, -1));
                down.ToolTip = units[i] + " 감소";
                captions[i] = new TextBlock { TextAlignment = TextAlignment.Center, FontSize = 17 };
                wheel.Children.Add(up);
                wheel.Children.Add(captions[i]);
                wheel.Children.Add(down);
                wheel.PreviewMouseWheel += (_, e) => { Step(axis, Math.Sign(e.Delta)); e.Handled = true; };
                wheels.Children.Add(wheel);
            }
            var week = new UniformGrid { Columns = 7, Margin = new Thickness(0, 8, 0, 3) };
            foreach (char label in "일월화수목금토")
                week.Children.Add(new TextBlock { Text = label.ToString(), TextAlignment = TextAlignment.Center });
            panel.Children.Add(week);
            panel.Children.Add(grid);
            panel.Children.Add(message);
            var actions = new UniformGrid { Columns = 3, Margin = new Thickness(0, 8, 0, 0) };
            var direct = Button("숫자 입력", () => {
                if (pendingStart != null)
                {
                    start.Text = pendingStart;
                    if (!Allowed(ConvertDay(end.Text))) end.Text = pendingStart;
                }
                picker.Close();
                var target = choosingEnd ? end : start;
                target.Focus();
                target.SelectAll();
            });
            actions.Children.Add(direct);
            var cancel = Button("취소", picker.Close);
            cancel.IsCancel = true;
            actions.Children.Add(cancel);
            accept = Button("", () => SelectDay(values[2]));
            actions.Children.Add(accept);
            panel.Children.Add(actions);

            void Refresh()
            {
                picker.Title = (choosingEnd ? "종료일 선택" : "시작일 선택") + " · " + (lunar ? (leap ? "음력 윤달" : "음력") : "양력");
                DateTime? first = ConvertDay(Stamp(1));
                length = 0;
                if (first.HasValue)
                {
                    if (lunar) { while (length < 30 && ConvertDay(Stamp(length + 1)).HasValue) length++; }
                    else length = DateTime.DaysInMonth(values[0], values[1]);
                }
                values[2] = Clamp(values[2], 1, Math.Max(1, length));
                for (int i = 0; i < units.Length; i++) captions[i].Text = values[i] + units[i];
                accept.Content = choosingEnd ? "완료" : "다음";
                accept.IsEnabled = Allowed(ConvertDay(Stamp(values[2])));
                message.Visibility = length == 0 ? Visibility.Visible : Visibility.Collapsed;
                grid.Children.Clear();
                if (!first.HasValue) return;
                for (int i = 0; i < (int)first.Value.DayOfWeek; i++) grid.Children.Add(new Border());
                for (int n = 1; n <= length; n++)
                {
                    int day = n;
                    var button = Button(day.ToString(), () => SelectDay(day));
                    button.Padding = new Thickness(0, 5, 0, 5);
                    button.IsEnabled = Allowed(first.Value.AddDays(n - 1));
                    if (day == values[2]) button.Background = Brush("#357568");
                    grid.Children.Add(button);
                }
            }
            void Load(string value)
            {
                if (minimum.HasValue && !Allowed(ConvertDay(value))) value = pendingStart ?? start.Text;
                value = Almanac.Normalize(value ?? "");
                if (!Regex.IsMatch(value, @"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")) value = Almanac.Stamp(DateTime.Today);
                var parts = value.Split('-');
                values[0] = Clamp(int.Parse(parts[0]), 1900, lunar ? 2050 : 2099);
                values[1] = Clamp(int.Parse(parts[1]), 1, 12);
                values[2] = int.Parse(parts[2]);
                Refresh();
            }
            void SelectDay(int day)
            {
                string value = Stamp(day);
                var date = ConvertDay(value);
                if (!Allowed(date)) return;
                if (choosingEnd)
                {
                    if (pendingStart != null) start.Text = pendingStart;
                    end.Text = value;
                    picker.Close();
                }
                else
                {
                    pendingStart = value;
                    minimum = date;
                    choosingEnd = true;
                    Load(end.Text);
                }
            }
            Load(choosingEnd ? end.Text : start.Text);
            picker.ShowDialog();
        }
    }
}
