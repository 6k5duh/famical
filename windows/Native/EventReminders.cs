using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml;
using System.Xml.Linq;

namespace Famical.Windows
{
    internal sealed class ReminderItem
    {
        internal string DedupKey;
        internal string Title;
        internal string Clock;
        internal string CategoryPrefix;
        internal DateTime EventTime;
    }

    internal sealed class EventReminders
    {
        internal const int LeadMinutes = 30;
        private const int GraceMinutes = 5;
        private readonly Almanac almanac = new Almanac();
        private readonly string stateFile;
        private readonly Dictionary<string, DateTime> delivered = new Dictionary<string, DateTime>(StringComparer.Ordinal);

        internal EventReminders(string dataDir)
        {
            stateFile = Path.Combine(dataDir, "reminders.xml");
            LoadDelivered();
        }

        internal List<ReminderItem> CollectDue(IEnumerable<NativeEvent> events, DateTime now)
        {
            PruneDelivered(now);
            var today = now.Date;
            var tomorrow = today.AddDays(1);
            var years = today.Year == tomorrow.Year ? new[] { today.Year } : new[] { today.Year, tomorrow.Year };
            var due = new List<ReminderItem>();
            var seenInBatch = new HashSet<string>(StringComparer.Ordinal);

            foreach (var item in events)
            {
                if (item == null || string.IsNullOrWhiteSpace(item.clock))
                    continue;
                if (!DateTime.TryParseExact(item.clock.Trim(), "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsedClock))
                    continue;

                string title = string.IsNullOrWhiteSpace(item.title) ? "일정" : item.title.Trim();
                string category = item.category ?? "family";

                foreach (int year in years)
                {
                    foreach (var span in almanac.Spans(item, year))
                    {
                        var start = span.Item1 < today ? today : span.Item1;
                        var end = span.Item2 > tomorrow ? tomorrow : span.Item2;
                        for (var day = start; day <= end; day = day.AddDays(1))
                        {
                            if (category == "work" && span.Item1 != span.Item2 && !Almanac.Weekday(day))
                                continue;
                            var eventTime = day.Date + parsedClock.TimeOfDay;
                            var triggerAt = eventTime.AddMinutes(-LeadMinutes);
                            if (triggerAt > now || triggerAt < now.AddMinutes(-GraceMinutes) || eventTime <= now)
                                continue;
                            string dedupKey = $"{Almanac.Stamp(day)}|{item.clock.Trim()}|{title}";
                            if (delivered.ContainsKey(dedupKey) || !seenInBatch.Add(dedupKey))
                                continue;
                            due.Add(new ReminderItem
                            {
                                DedupKey = dedupKey,
                                Title = title,
                                Clock = item.clock.Trim(),
                                CategoryPrefix = CategoryLabel(category),
                                EventTime = eventTime
                            });
                        }
                    }
                }
            }

            if (due.Count > 0)
            {
                due.Sort((a, b) =>
                {
                    int cmp = a.EventTime.CompareTo(b.EventTime);
                    return cmp != 0 ? cmp : string.Compare(a.Title, b.Title, StringComparison.CurrentCulture);
                });
                foreach (var r in due)
                    delivered[r.DedupKey] = now;
                SaveDelivered();
            }

            return due;
        }

        private static string CategoryLabel(string category)
        {
            if (category == "work") return "[회사] ";
            if (category == "personal") return "[개인] ";
            return "[가족] ";
        }

        private void PruneDelivered(DateTime now)
        {
            var cutoff = now.AddDays(-3);
            var expired = delivered.Where(kv => kv.Value < cutoff).Select(kv => kv.Key).ToList();
            if (expired.Count == 0)
                return;
            foreach (var key in expired)
                delivered.Remove(key);
            SaveDelivered();
        }

        private void LoadDelivered()
        {
            try
            {
                if (!File.Exists(stateFile))
                    return;
                var root = XElement.Load(stateFile);
                foreach (var entry in root.Elements("item"))
                {
                    string key = (string)entry.Attribute("key");
                    string at = (string)entry.Attribute("at");
                    if (!string.IsNullOrEmpty(key) &&
                        DateTime.TryParse(at, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var stamp))
                    {
                        delivered[key] = stamp;
                    }
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is XmlException)
            {
            }
        }

        private void SaveDelivered()
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(stateFile));
                var root = new XElement("reminders",
                    delivered.Select(kv => new XElement("item",
                        new XAttribute("key", kv.Key),
                        new XAttribute("at", kv.Value.ToString("O", CultureInfo.InvariantCulture)))));
                root.Save(stateFile);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
