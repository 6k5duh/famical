package org.famical.calendar;

import android.content.Context;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;

/**
 * Isolated temporary 2027 C-team (1직/2직/3직 + companion B-team status) schedule.
 * Can be disabled from settings via {@link #PREF_ENABLED} or removed cleanly when
 * temporary operation ends.
 */
final class ShiftTeamC {
  static final String PREF_ENABLED = "shift_team_c_enabled";
  static final LocalDate START = LocalDate.of(2027, 1, 4);
  static final LocalDate END = LocalDate.of(2027, 12, 31);
  private static final int[] SLOT_ORDER = {3, 2, 1};

  static final class Info {
    final int slot;
    final String label;

    Info(int slot, String label) {
      this.slot = slot;
      this.label = label;
    }
  }

  private ShiftTeamC() {}

  static boolean isEnabled(Context context) {
    return context
        .getApplicationContext()
        .getSharedPreferences("famical", Context.MODE_PRIVATE)
        .getBoolean(PREF_ENABLED, true);
  }

  static void setEnabled(Context context, boolean enabled) {
    context
        .getApplicationContext()
        .getSharedPreferences("famical", Context.MODE_PRIVATE)
        .edit()
        .putBoolean(PREF_ENABLED, enabled)
        .apply();
  }

  static Info forDate(LocalDate date) {
    if (date == null
        || date.getDayOfWeek() == DayOfWeek.SUNDAY
        || date.isBefore(START)
        || date.isAfter(END)) {
      return null;
    }
    long weeks = Math.floorDiv(ChronoUnit.DAYS.between(START, date), 7);
    int slot = SLOT_ORDER[Math.floorMod(weeks, 3)];
    String bStatus = WidgetSummary.nightShift(date, "B") ? "B야간" : "B주간";
    return new Info(slot, slot + "직(" + bStatus + ")");
  }

  static String widgetHeader(LocalDate date) {
    Info info = forDate(date);
    return info == null ? "" : "C조 " + info.label;
  }
}
