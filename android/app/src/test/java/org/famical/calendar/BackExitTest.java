package org.famical.calendar;

import static org.junit.Assert.*;

import android.os.Looper;
import android.view.View;
import android.widget.TextView;
import java.time.Duration;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class BackExitTest {
  private TextView exitPrompt(MainActivity activity) throws Exception {
    var field = MainActivity.class.getDeclaredField("exitPrompt");
    field.setAccessible(true);
    return (TextView) field.get(activity);
  }

  @Test
  public void singleBackShowsPromptForOneSecondAndSecondBackWithinOneSecondExits()
      throws Exception {
    try (var controller = Robolectric.buildActivity(MainActivity.class).create().start().resume()) {
      MainActivity activity = controller.get();
      TextView prompt = exitPrompt(activity);
      assertEquals(View.GONE, prompt.getVisibility());

      activity.onBackPressed();
      assertFalse(activity.isFinishing());
      assertEquals(View.VISIBLE, prompt.getVisibility());
      assertEquals("뒤로가기를 한번 더 동작하면 종료됩니다", prompt.getText().toString());

      Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1000));
      assertEquals(View.GONE, prompt.getVisibility());
      assertFalse(activity.isFinishing());

      activity.onBackPressed();
      assertFalse(activity.isFinishing());
      assertEquals(View.VISIBLE, prompt.getVisibility());

      Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500));
      activity.onBackPressed();
      assertTrue(activity.isFinishing());
      assertEquals(View.GONE, prompt.getVisibility());
    }
  }
}
