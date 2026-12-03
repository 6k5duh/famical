package org.famical.calendar;

import static org.junit.Assert.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.view.View;
import android.widget.EditText;
import java.util.ArrayList;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlertDialog;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class RangeDatePickerTest {
  private View day(AlertDialog picker, String stamp) {
    ArrayList<View> found = new ArrayList<>();
    picker
        .getWindow()
        .getDecorView()
        .findViewsWithText(found, stamp, View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION);
    assertEquals(1, found.size());
    return found.get(0);
  }

  @Test
  public void startTapAdvancesToEndAndCancelDiscardsBothDates() {
    try (var controller = Robolectric.buildActivity(Activity.class).setup()) {
      Activity activity = controller.get();
      EditText start = new EditText(activity), end = new EditText(activity);
      start.setText("2028-02-01");
      end.setText("2028-02-02");
      for (boolean cancel : new boolean[] {true, false}) {
        RangeDatePicker.open(activity, start, end, false, false, false);
        AlertDialog picker = ShadowAlertDialog.getLatestAlertDialog();
        assertTrue(day(picker, "2028-02-29").performClick());
        assertFalse(day(picker, "2028-02-28").isEnabled());
        if (cancel) {
          picker.getButton(AlertDialog.BUTTON_NEGATIVE).performClick();
          assertEquals("2028-02-01", start.getText().toString());
          assertEquals("2028-02-02", end.getText().toString());
        } else {
          day(picker, "2028-02-29").performClick();
          assertEquals("2028-02-29", start.getText().toString());
          assertEquals("2028-02-29", end.getText().toString());
        }
      }
    }
  }

  @Test
  public void endOnlyCanSelectLunarFebruaryThirty() {
    try (var controller = Robolectric.buildActivity(Activity.class).setup()) {
      Activity activity = controller.get();
      EditText start = new EditText(activity), end = new EditText(activity);
      start.setText("2024-02-27");
      end.setText("2024-02-28");
      RangeDatePicker.open(activity, start, end, true, true, false);
      AlertDialog picker = ShadowAlertDialog.getLatestAlertDialog();
      day(picker, "2024-02-30").performClick();
      assertEquals("2024-02-27", start.getText().toString());
      assertEquals("2024-02-30", end.getText().toString());
    }
  }
}
