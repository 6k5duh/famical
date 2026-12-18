package org.famical.calendar;

import static org.junit.Assert.*;

import android.content.Context;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class SessionCookiesTest {
  @Test
  public void storesReadsUpdatesAndClearsOriginCookies() {
    Context context = RuntimeEnvironment.getApplication();
    String origin = "https://famical.example.test/";
    SessionCookies.clear(context, origin);
    assertNull(SessionCookies.get(context, origin));

    SessionCookies.set(
        context,
        origin,
        "session=abc123; HttpOnly; Path=/; Secure; SameSite=Lax");
    assertEquals("session=abc123", SessionCookies.get(context, "https://famical.example.test"));

    SessionCookies.set(context, origin, "session=; Max-Age=0; Path=/; Secure");
    assertNull(SessionCookies.get(context, origin));

    SessionCookies.set(context, origin, "session=xyz789; Path=/; Secure");
    assertEquals("session=xyz789", SessionCookies.get(context, origin));
    SessionCookies.clear(context, origin);
    assertNull(SessionCookies.get(context, origin));
  }
}
