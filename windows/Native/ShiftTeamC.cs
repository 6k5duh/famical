using System;

namespace Famical.Windows
{
    /// <summary>
    /// Isolated 2027 temporary C-team 3-shift schedule module.
    /// Remove this file and its references when temporary C-team operation ends.
    /// </summary>
    internal static class ShiftTeamC
    {
        internal sealed class Info
        {
            public readonly int Slot; // 1, 2, or 3
            public readonly string ShortLabel;
            public readonly string TeamALabel;
            public readonly string TeamBLabel;
            public readonly string Label;
            public readonly string BackgroundHex;

            public Info(int slot, string shortLabel, string teamALabel, string teamBLabel, string backgroundHex)
            {
                Slot = slot;
                ShortLabel = shortLabel;
                TeamALabel = teamALabel;
                TeamBLabel = teamBLabel;
                Label = shortLabel + " " + teamALabel + " / " + teamBLabel;
                BackgroundHex = backgroundHex;
            }
        }

        // 2027-01-04 (Mon) ~ 2027-12-31 (Fri): 3직 -> 2직 -> 1직 weekly rotation
        private static readonly DateTime Start = new DateTime(2027, 1, 4);
        private static readonly DateTime End = new DateTime(2027, 12, 31);
        private static readonly DateTime AbAnchor = new DateTime(2026, 11, 16);

        internal static Info ForDate(DateTime day)
        {
            var date = day.Date;
            if (date < Start || date > End || date.DayOfWeek == DayOfWeek.Sunday)
                return null;

            int cWeeks = (int)((date - Start).TotalDays / 7);
            int mod = ((cWeeks % 3) + 3) % 3;

            long abWeeks = (long)Math.Floor((date - AbAnchor).TotalDays / 7);
            bool aNight = ((abWeeks % 2) + 2) % 2 == 0;
            string teamA = aNight ? "A조 야간" : "A조 주간";
            string teamB = aNight ? "B조 주간" : "B조 야간";

            switch (mod)
            {
                case 0:
                    return new Info(3, "3직", teamA, teamB, "#3d2c56");
                case 1:
                    return new Info(2, "2직", teamA, teamB, "#1f4534");
                default:
                    return new Info(1, "1직", teamA, teamB, "#18404f");
            }
        }
    }
}
