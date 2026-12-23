package org.famical.calendar;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Delivers 30-minute event reminders and restores schedules after reboot or clock changes. */
public final class EventReminderReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    if (intent == null) return;
    String action = intent.getAction();
    if (EventReminders.ACTION_REMINDER.equals(action)) {
      EventReminders.onAlarmFired(context);
      return;
    }
    if (Intent.ACTION_BOOT_COMPLETED.equals(action)
        || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
        || Intent.ACTION_TIME_CHANGED.equals(action)
        || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
      EventReminders.reschedule(context);
      CalendarWidget.scheduleBoundary(
          context, context.getSharedPreferences("famical", Context.MODE_PRIVATE));
    }
  }
}
