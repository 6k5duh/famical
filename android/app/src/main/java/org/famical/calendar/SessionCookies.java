package org.famical.calendar;

import android.content.Context;
import android.content.SharedPreferences;
import java.net.HttpCookie;
import java.net.URI;
import java.util.Iterator;
import java.util.List;
import org.json.JSONObject;

/** Lightweight SharedPreferences-backed HTTP cookie store avoiding WebView/Chromium startup. */
final class SessionCookies {
  private static final String PREFS = "famical_cookies";

  private SessionCookies() {}

  private static SharedPreferences prefs(Context context) {
    return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
  }

  private static String key(String url) {
    if (url == null) return "";
    String trimmed = url.trim();
    if (trimmed.isEmpty()) return "";
    try {
      URI uri = URI.create(trimmed);
      if (uri.getScheme() != null && uri.getHost() != null) {
        StringBuilder out =
            new StringBuilder()
                .append(uri.getScheme().toLowerCase(java.util.Locale.ROOT))
                .append("://")
                .append(uri.getHost().toLowerCase(java.util.Locale.ROOT));
        if (uri.getPort() != -1) out.append(':').append(uri.getPort());
        return out.toString();
      }
    } catch (IllegalArgumentException ignored) {
    }
    return trimmed;
  }

  private static JSONObject load(SharedPreferences prefs, String key) {
    String raw = prefs.getString(key, "");
    if (raw == null || raw.isEmpty()) return new JSONObject();
    try {
      return new JSONObject(raw);
    } catch (Exception e) {
      return new JSONObject();
    }
  }

  static synchronized String get(Context context, String url) {
    String origin = key(url);
    if (origin.isEmpty()) return null;
    JSONObject jar = load(prefs(context), origin);
    if (jar.length() == 0) return null;
    StringBuilder out = new StringBuilder();
    Iterator<String> names = jar.keys();
    while (names.hasNext()) {
      String name = names.next();
      String value = jar.optString(name, "");
      if (name.isEmpty() || value.isEmpty()) continue;
      if (out.length() > 0) out.append("; ");
      out.append(name).append('=').append(value);
    }
    return out.length() == 0 ? null : out.toString();
  }

  static synchronized void set(Context context, String url, String setCookieHeader) {
    String origin = key(url);
    if (origin.isEmpty() || setCookieHeader == null || setCookieHeader.trim().isEmpty()) return;
    SharedPreferences store = prefs(context);
    JSONObject jar = load(store, origin);
    try {
      List<HttpCookie> parsed = HttpCookie.parse(setCookieHeader);
      for (HttpCookie cookie : parsed) {
        String name = cookie.getName();
        if (name == null || name.isEmpty()) continue;
        String value = cookie.getValue();
        if (cookie.hasExpired()
            || cookie.getMaxAge() == 0
            || value == null
            || value.isEmpty()) {
          jar.remove(name);
        } else {
          jar.put(name, value);
        }
      }
    } catch (Exception ignored) {
      return;
    }
    if (jar.length() == 0) store.edit().remove(origin).apply();
    else store.edit().putString(origin, jar.toString()).apply();
  }

  static synchronized void clear(Context context, String url) {
    String origin = key(url);
    if (origin.isEmpty()) return;
    prefs(context).edit().remove(origin).apply();
  }
}
