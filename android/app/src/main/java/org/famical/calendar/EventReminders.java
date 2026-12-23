package org.famical.calendar;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONObject;

/** Schedules and posts local notifications 30 minutes before timed calendar events. */
final class EventReminders {
  static final String ACTION_REMINDER = "org.famical.calendar.EVENT_REMINDER";
  static final String CHANNEL_ID = "event_reminders";
  static final String PREF_ENABLED = "event_reminders_enabled";
  static final int LEAD_MINUTES = 30;
  private static final String DELIVERED_PREFS = "famical_reminders";
  private static final int LOOKAHEAD_DAYS = 14;
  private static final int ALARM_REQUEST_CODE = 2026;

  static final class Reminder {
    final String dedupKey;
    final String title;
    final String category;
    final String clock;
    final LocalDate date;
    final LocalDateTime eventTime;
    final LocalDateTime triggerAt;

    Reminder(
        String dedupKey,
        String title,
        String category,
        String clock,
        LocalDate date,
        LocalDateTime eventTime,
        LocalDateTime triggerAt) {
      this.dedupKey = dedupKey;
      this.title = title;
      this.category = category;
      this.clock = clock;
      this.date = date;
      this.eventTime = eventTime;
      this.triggerAt = triggerAt;
    }
  }

  private EventReminders() {}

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
    if (enabled) reschedule(context);
    else cancel(context);
  }

  static boolean hasNotificationPermission(Context context) {
    if (Build.VERSION.SDK_INT < 33) return true;
    return context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
        == PackageManager.PERMISSION_GRANTED;
  }

  static List<Reminder> collectUpcoming(
      Map<String, JSONObject> items,
      NativeCalendar calendar,
      LocalDateTime now,
      int lookaheadDays) {
    LocalDate today = now.toLocalDate();
    LocalDate windowEnd = today.plusDays(Math.max(1, lookaheadDays));
    List<Reminder> result = new ArrayList<>();
    Set<String> seen = new HashSet<>();

    for (JSONObject event : items.values()) {
      if (event == null) continue;
      String clock = event.optString("clock", "").trim();
      if (clock.isEmpty()) continue;
      LocalTime time;
      try {
        time = LocalTime.parse(clock);
      } catch (DateTimeParseException ignored) {
        continue;
      }
      String title = event.optString("title", "일정").trim();
      if (title.isEmpty()) title = "일정";
      String category = event.optString("category", "family");

      Set<Integer> years = new HashSet<>();
      years.add(today.getYear());
      years.add(windowEnd.getYear());
      for (int year : years) {
        for (LocalDate[] span : calendar.spans(event, year)) {
          LocalDate start = span[0].isBefore(today) ? today : span[0];
          LocalDate end = span[1].isAfter(windowEnd) ? windowEnd : span[1];
          for (LocalDate day = start; !day.isAfter(end); day = day.plusDays(1)) {
            if ("work".equals(category)
                && !span[0].equals(span[1])
                && !NativeCalendar.weekday(day)) continue;
            LocalDateTime eventTime = LocalDateTime.of(day, time);
            LocalDateTime triggerAt = eventTime.minusMinutes(LEAD_MINUTES);
            if (!eventTime.isAfter(now.minusMinutes(5))) continue;
            String dedupKey = day + "|" + clock + "|" + title;
            if (!seen.add(dedupKey)) continue;
            result.add(new Reminder(dedupKey, title, category, clock, day, eventTime, triggerAt));
          }
        }
      }
    }

    Collections.sort(
        result,
        Comparator.comparing((Reminder r) -> r.triggerAt)
            .thenComparing(r -> r.eventTime)
            .thenComparing(r -> r.title));
    return result;
  }

  static void reschedule(Context context) {
    Context app = context.getApplicationContext();
    if (!isEnabled(app)) {
      cancel(app);
      return;
    }
    try {
      NativeStore store = NativeStore.get(app);
      if (store.view().optJSONObject("user") == null) {
        cancel(app);
        return;
      }
      LocalDateTime now = LocalDateTime.now();
      SharedPreferences delivered = app.getSharedPreferences(DELIVERED_PREFS, Context.MODE_PRIVATE);
      pruneDelivered(delivered, now);
      List<Reminder> upcoming =
          collectUpcoming(store.items(), NativeCalendar.get(app), now, LOOKAHEAD_DAYS);

      LocalDateTime nextTrigger = null;
      for (Reminder r : upcoming) {
        if (delivered.contains(r.dedupKey)) continue;
        if (r.triggerAt.isAfter(now)) {
          nextTrigger = r.triggerAt;
          break;
        }
      }
      if (nextTrigger == null) {
        cancel(app);
        return;
      }
      scheduleAlarm(app, nextTrigger);
    } catch (Exception ignored) {
      /* Scheduling will retry on next sync or app open. */
    }
  }

  static void onAlarmFired(Context context) {
    Context app = context.getApplicationContext();
    if (!isEnabled(app)) {
      cancel(app);
      return;
    }
    try {
      NativeStore store = NativeStore.get(app);
      if (store.view().optJSONObject("user") == null) {
        cancel(app);
        return;
      }
      LocalDateTime now = LocalDateTime.now();
      SharedPreferences delivered = app.getSharedPreferences(DELIVERED_PREFS, Context.MODE_PRIVATE);
      pruneDelivered(delivered, now);
      List<Reminder> upcoming =
          collectUpcoming(store.items(), NativeCalendar.get(app), now, LOOKAHEAD_DAYS);
      SharedPreferences.Editor editor = delivered.edit();
      boolean anyMarked = false;
      for (Reminder r : upcoming) {
        if (delivered.contains(r.dedupKey)) continue;
        if (!r.triggerAt.isAfter(now.plusSeconds(60)) && r.eventTime.isAfter(now.minusMinutes(5))) {
          if (postNotification(app, r)) {
            editor.putLong(r.dedupKey, System.currentTimeMillis());
            anyMarked = true;
          }
        }
      }
      if (anyMarked) editor.apply();
    } catch (Exception ignored) {
      /* Keep alarm loop alive even if storage read fails momentarily. */
    } finally {
      reschedule(app);
    }
  }

  static void cancel(Context context) {
    Context app = context.getApplicationContext();
    AlarmManager alarms = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
    if (alarms == null) return;
    alarms.cancel(alarmIntent(app));
  }

  static void clearDelivered(Context context) {
    context
        .getApplicationContext()
        .getSharedPreferences(DELIVERED_PREFS, Context.MODE_PRIVATE)
        .edit()
        .clear()
        .apply();
  }

  private static PendingIntent alarmIntent(Context app) {
    Intent intent = new Intent(app, EventReminderReceiver.class).setAction(ACTION_REMINDER);
    return PendingIntent.getBroadcast(
        app,
        ALARM_REQUEST_CODE,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
  }

  private static void scheduleAlarm(Context app, LocalDateTime at) {
    AlarmManager alarms = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
    if (alarms == null) return;
    long millis = at.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
    PendingIntent pending = alarmIntent(app);
    try {
      if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pending);
      } else {
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pending);
      }
    } catch (SecurityException e) {
      alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pending);
    }
  }

  private static void ensureChannel(NotificationManager nm) {
    NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
    if (existing != null) return;
    NotificationChannel channel =
        new NotificationChannel(CHANNEL_ID, "일정 알림", NotificationManager.IMPORTANCE_HIGH);
    channel.setDescription("시간이 포함된 일정 시작 30분 전 알림");
    nm.createNotificationChannel(channel);
  }

  private static String categoryLabel(String category) {
    if ("work".equals(category)) return "[회사] ";
    if ("personal".equals(category)) return "[개인] ";
    return "[가족] ";
  }

  private static boolean postNotification(Context app, Reminder reminder) {
    if (!hasNotificationPermission(app)) return false;
    NotificationManager nm =
        (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm == null) return false;
    ensureChannel(nm);
    Intent open =
        new Intent(app, MainActivity.class)
            .setAction(Intent.ACTION_VIEW)
            .setData(Uri.parse("famical://calendar/" + reminder.date))
            .addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    int notificationId = 10000 + (reminder.dedupKey.hashCode() & 0x7fffffff) % 50000;
    PendingIntent contentIntent =
        PendingIntent.getActivity(
            app,
            notificationId,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification notification =
        new Notification.Builder(app, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(reminder.clock + " 일정 (30분 전)")
            .setContentText(categoryLabel(reminder.category) + reminder.title)
            .setContentIntent(contentIntent)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_EVENT)
            .build();
    nm.notify(notificationId, notification);
    return true;
  }

  private static void pruneDelivered(SharedPreferences delivered, LocalDateTime now) {
    long cutoff =
        now.minusDays(3).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
    Map<String, ?> all = delivered.getAll();
    SharedPreferences.Editor editor = null;
    for (Map.Entry<String, ?> entry : all.entrySet()) {
      Object v = entry.getValue();
      if (!(v instanceof Long) || ((Long) v) < cutoff) {
        if (editor == null) editor = delivered.edit();
        editor.remove(entry.getKey());
      }
    }
    if (editor != null) editor.apply();
  }
}
