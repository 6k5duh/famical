package org.famical.calendar;

import static org.junit.Assert.*;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class EventRemindersTest {

  @Test
  public void collectsTimedEventsThirtyMinutesBeforeAndSkipsAllDayAndWorkWeekends()
      throws Exception {
    Context context = RuntimeEnvironment.getApplication();
    NativeCalendar calendar = NativeCalendar.get(context);
    Map<String, JSONObject> items = new LinkedHashMap<>();
    items.put(
        "allday",
        new JSONObject()
            .put("title", "종일 일정")
            .put("day", "2026-11-20")
            .put("end_day", "2026-11-20")
            .put("clock", "")
            .put("category", "family"));
    items.put(
        "timed",
        new JSONObject()
            .put("title", "치과 예약")
            .put("day", "2026-11-20")
            .put("end_day", "2026-11-20")
            .put("clock", "14:00")
            .put("category", "family"));
    items.put(
        "midnight",
        new JSONObject()
            .put("title", "자정 점검")
            .put("day", "2026-11-21")
            .put("end_day", "2026-11-21")
            .put("clock", "00:15")
            .put("category", "personal"));
    items.put(
        "workRange",
        new JSONObject()
            .put("title", "생산 회의")
            .put("day", "2026-11-20")
            .put("end_day", "2026-11-23")
            .put("clock", "09:00")
            .put("category", "work"));

    List<EventReminders.Reminder> list =
        EventReminders.collectUpcoming(
            items, calendar, LocalDateTime.of(2026, 11, 20, 8, 0), 7);

    // 2026-11-20 is Fri: workRange occurs Fri (11-20) and Mon (11-23), skipping Sat/Sun.
    assertEquals(4, list.size());
    assertEquals("생산 회의", list.get(0).title);
    assertEquals(LocalDateTime.of(2026, 11, 20, 8, 30), list.get(0).triggerAt);
    assertEquals("치과 예약", list.get(1).title);
    assertEquals(LocalDateTime.of(2026, 11, 20, 13, 30), list.get(1).triggerAt);
    assertEquals("자정 점검", list.get(2).title);
    assertEquals(LocalDateTime.of(2026, 11, 20, 23, 45), list.get(2).triggerAt);
    assertEquals("생산 회의", list.get(3).title);
    assertEquals(LocalDate.of(2026, 11, 23), list.get(3).date);
    assertEquals(LocalDateTime.of(2026, 11, 23, 8, 30), list.get(3).triggerAt);
  }

  @Test
  public void alarmPostsNotificationOnceForDueTimedEvent() throws Exception {
    Context context = RuntimeEnvironment.getApplication();
    Shadows.shadowOf((android.app.Application) context)
        .grantPermissions(Manifest.permission.POST_NOTIFICATIONS);
    EventReminders.clearDelivered(context);
    EventReminders.setEnabled(context, true);

    LocalDateTime eventTime = LocalDateTime.now().plusMinutes(30).withSecond(0).withNano(0);
    String clock =
        String.format(
            java.util.Locale.ROOT, "%02d:%02d", eventTime.getHour(), eventTime.getMinute());

    NativeStore store = NativeStore.get(context);
    JSONObject state =
        new JSONObject()
            .put("user", new JSONObject().put("id", 1).put("name", "정성대"))
            .put(
                "events",
                new JSONArray()
                    .put(
                        new JSONObject()
                            .put("id", 101)
                            .put("title", "병원 방문")
                            .put("day", eventTime.toLocalDate().toString())
                            .put("end_day", eventTime.toLocalDate().toString())
                            .put("clock", clock)
                            .put("category", "family")
                            .put("calendar_type", "solar")
                            .put("annual", false)
                            .put("leap", false)));
    var stateField = NativeStore.class.getDeclaredField("state");
    stateField.setAccessible(true);
    stateField.set(store, state);

    NotificationManager nm =
        (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    nm.cancelAll();

    EventReminders.onAlarmFired(context);
    List<Notification> posted = Shadows.shadowOf(nm).getAllNotifications();
    assertEquals(1, posted.size());
    assertEquals(
        clock + " 일정 (30분 전)",
        posted.get(0).extras.getCharSequence(Notification.EXTRA_TITLE).toString());
    assertEquals(
        "[가족] 병원 방문",
        posted.get(0).extras.getCharSequence(Notification.EXTRA_TEXT).toString());

    // Firing again immediately does not duplicate the already-delivered reminder.
    nm.cancelAll();
    EventReminders.onAlarmFired(context);
    assertEquals(0, Shadows.shadowOf(nm).getAllNotifications().size());

    EventReminders.cancel(context);
    EventReminders.clearDelivered(context);
  }
}
