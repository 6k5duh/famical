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

        // 2027-01-04 (Mon) ~ 2027-12-31 (Fri):
        // Week 0: C1=1직, C2=2직, C=3직; rotates 3직 -> 2직 -> 1직 weekly
        private static readonly DateTime Start = new DateTime(2027, 1, 4);
        private static readonly DateTime End = new DateTime(2027, 12, 31);
        private static readonly DateTime AbAnchor = new DateTime(2026, 11, 16);

        internal static bool IsTeam(string team) =>
            team == "C" || team == "C1" || team == "C2";

        internal static string FallbackTeam(string team) =>
            team == "C1" ? "A" : "B";

        internal static Info ForDate(DateTime day, string team = "C")
        {
            var date = day.Date;
            if (!IsTeam(team) || date < Start || date > End || date.DayOfWeek == DayOfWeek.Sunday)
                return null;

            int cWeeks = (int)((date - Start).TotalDays / 7);
            int startOffset = team == "C1" ? 2 : team == "C2" ? 1 : 0;
            int mod = (((cWeeks + startOffset) % 3) + 3) % 3;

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
