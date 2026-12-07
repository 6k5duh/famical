package org.famical.calendar;

import static org.junit.Assert.*;

import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.view.View;
import android.widget.LinearLayout;
import java.util.ArrayList;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlertDialog;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class AppearanceTest {
  private SharedPreferences preferences() {
    return RuntimeEnvironment.getApplication().getSharedPreferences("famical", 0);
  }

  private void check(MainActivity activity, boolean dark) {
    int flag = activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
    assertEquals(dark ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO, flag);
    LinearLayout root =
        (LinearLayout)
            ((android.view.ViewGroup) activity.findViewById(android.R.id.content)).getChildAt(0);
    assertEquals(dark ? 0xff141c20 : 0xfff6f5ef, ((ColorDrawable) root.getBackground()).getColor());
    int ink = activity.getColor(R.color.calendar_ink);
    for (int background :
        new int[] {
          R.color.calendar_surface,
          R.color.calendar_day_cell,
          R.color.calendar_night_cell,
          R.color.calendar_holiday_cell
        }) {
      double a = Color.luminance(ink), b = Color.luminance(activity.getColor(background));
      assertTrue((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5);
    }
  }

  @Test
  public void defaultFollowsSystemAndOverridesSurviveRestart() {
    for (boolean systemDark : new boolean[] {false, true}) {
      RuntimeEnvironment.setQualifiers(systemDark ? "+night" : "+notnight");
      for (String mode : new String[] {null, "light", "dark", "system"}) {
        preferences().edit().putString("appearance_mode", mode).commit();
        try (var controller = Robolectric.buildActivity(MainActivity.class).create()) {
          check(
              controller.get(),
              mode == null || mode.equals("system") ? systemDark : mode.equals("dark"));
        }
      }
    }
  }

  @Test
  @Config(qualifiers = "notnight")
  public void runningCalendarTracksSystemNightChanges() {
    try (var controller = Robolectric.buildActivity(MainActivity.class).setup()) {
      check(controller.get(), false);
      Configuration next = new Configuration(controller.get().getResources().getConfiguration());
      next.uiMode = (next.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | Configuration.UI_MODE_NIGHT_YES;
      controller.configurationChange(next);
      check(controller.get(), true);
      Configuration day = new Configuration(next);
      day.uiMode = (day.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | Configuration.UI_MODE_NIGHT_NO;
      controller.configurationChange(day);
      check(controller.get(), false);
    }
  }

  @Test
  public void settingsPickerSavesSelectedModeBeforeLogin() {
    try (var controller =
        Robolectric.buildActivity(MainActivity.class).create().start().visible()) {
      ArrayList<View> matches = new ArrayList<>();
      controller
          .get()
          .getWindow()
          .getDecorView()
          .findViewsWithText(matches, "설정", View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION);
      matches.get(0).performClick();
      AlertDialog settings = ShadowAlertDialog.getLatestAlertDialog();
      matches.clear();
      settings
          .getWindow()
          .getDecorView()
          .findViewsWithText(matches, "화면 모드 · 시스템 설정 따르기", View.FIND_VIEWS_WITH_TEXT);
      matches.get(0).performClick();
      AlertDialog picker = ShadowAlertDialog.getLatestAlertDialog();
      assertEquals(0, picker.getListView().getCheckedItemPosition());
      assertEquals("일반 모드", picker.getListView().getItemAtPosition(1));
      assertEquals("다크 모드", picker.getListView().getItemAtPosition(2));
      picker.getListView().performItemClick(null, 2, 2);
      assertEquals("dark", preferences().getString("appearance_mode", ""));
    }
  }
}
