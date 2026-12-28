package org.famical.calendar;

import android.animation.*;
import android.content.Context;
import android.graphics.*;
import android.view.*;
import java.time.*;
import java.util.*;
import org.json.*;

final class NativeMonthView extends View {
  static final class Entry {
    final String key;
    final JSONObject event;
    final LocalDate start, end;

    Entry(String key, JSONObject event, LocalDate start, LocalDate end) {
      this.key = key;
      this.event = event;
      this.start = start;
      this.end = end;
    }

    String progress(LocalDate day) {
      return event.optString("category").equals("work") && !start.equals(end)
          ? " ("
              + NativeCalendar.weekdays(start, day)
              + "/"
              + NativeCalendar.weekdays(start, end)
              + ")"
          : "";
    }
  }

  // Resolve once for this themed activity, outside the calendar drawing loop.
  private final int colorInk,
      colorSurface,
      colorSecondary,
      colorMoon,
      colorRed,
      colorSaturday,
      colorHolidayLabel,
      colorHolidayCell,
      colorNightCell,
      colorDayCell,
      colorC1Cell,
      colorC2Cell,
      colorC3Cell,
      colorLine,
      colorTodayLine,
      colorSelection,
      colorAccent;
  private final NativeCalendar calendar;
  private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
  private final RectF cellRect = new RectF();
  private final Path cellClip = new Path();
  private final ArrayList<List<Entry>> items = new ArrayList<>();
  private LocalDate first;
  private YearMonth month = YearMonth.now();
  private JSONObject user = new JSONObject();
  private int count = 35;
  private Bitmap previousMonth;
  private ValueAnimator monthAnimator;
  private float monthProgress = 1;
  private int monthDirection;

  void animateMonth(int direction) {
    if (!ValueAnimator.areAnimatorsEnabled()
        || getWidth() <= 0
        || getHeight() <= 0
        || first == null) {
      finishMonthAnimation();
      return;
    }
    Bitmap snapshot = Bitmap.createBitmap(getWidth(), getHeight(), Bitmap.Config.ARGB_8888);
    draw(new Canvas(snapshot));
    finishMonthAnimation();
    previousMonth = snapshot;
    monthDirection = direction > 0 ? 1 : -1;
    monthProgress = 0;
    ValueAnimator animator = ValueAnimator.ofFloat(0, 1);
    monthAnimator = animator;
    animator.setDuration(240);
    animator.setInterpolator(new android.view.animation.DecelerateInterpolator(1.5f));
    animator.addUpdateListener(
        value -> {
          monthProgress = (float) value.getAnimatedValue();
          invalidate();
        });
    animator.addListener(
        new AnimatorListenerAdapter() {
          @Override
          public void onAnimationEnd(Animator animation) {
            if (monthAnimator == animation) {
              monthAnimator = null;
              previousMonth = null;
              monthProgress = 1;
              invalidate();
            }
          }
        });
    animator.start();
  }

  void finishMonthAnimation() {
    ValueAnimator animator = monthAnimator;
    monthAnimator = null;
    if (animator != null) animator.cancel();
    previousMonth = null;
    monthProgress = 1;
    invalidate();
  }

  @Override
  protected void onSizeChanged(int w, int h, int oldW, int oldH) {
    super.onSizeChanged(w, h, oldW, oldH);
    if (w != oldW || h != oldH) finishMonthAnimation();
  }

  @Override
  protected void onDetachedFromWindow() {
    finishMonthAnimation();
    super.onDetachedFromWindow();
  }

  private float downX, downY;
  private boolean tracking, moved;
  private LocalDate selected;
  private boolean compact;
  private java.util.function.IntConsumer moveMonth = delta -> {};
  private java.util.function.Consumer<Boolean> collapse = value -> {};

  void gestures(
      java.util.function.IntConsumer moveMonth, java.util.function.Consumer<Boolean> collapse) {
    this.moveMonth = moveMonth;
    this.collapse = collapse;
  }

  void selection(LocalDate date, boolean compact) {
    selected = date;
    this.compact = compact;
    invalidate();
  }

  List<Entry> entries(LocalDate date) {
    if (first == null) return Collections.emptyList();
    long index = java.time.temporal.ChronoUnit.DAYS.between(first, date);
    return index >= 0 && index < items.size()
        ? new ArrayList<>(items.get((int) index))
        : Collections.emptyList();
  }

  private java.util.function.BiConsumer<LocalDate, List<Entry>> select = (day, entries) -> {};

  NativeMonthView(Context context, NativeCalendar calendar) {
    super(context);
    this.calendar = calendar;
    colorInk = context.getColor(R.color.calendar_ink);
    colorSurface = context.getColor(R.color.calendar_surface);
    colorSecondary = context.getColor(R.color.calendar_secondary);
    colorMoon = context.getColor(R.color.calendar_moon);
    colorRed = context.getColor(R.color.calendar_red);
    colorSaturday = context.getColor(R.color.calendar_saturday);
    colorHolidayLabel = context.getColor(R.color.calendar_holiday_label);
    colorHolidayCell = context.getColor(R.color.calendar_holiday_cell);
    colorNightCell = context.getColor(R.color.calendar_night_cell);
    colorDayCell = context.getColor(R.color.calendar_day_cell);
    colorC1Cell = context.getColor(R.color.calendar_c1_cell);
    colorC2Cell = context.getColor(R.color.calendar_c2_cell);
    colorC3Cell = context.getColor(R.color.calendar_c3_cell);
    colorLine = context.getColor(R.color.calendar_line);
    colorTodayLine = context.getColor(R.color.calendar_today_line);
    colorSelection = context.getColor(R.color.calendar_selection);
    colorAccent = context.getColor(R.color.calendar_accent);
    setContentDescription("월 달력. 좌우로 밀어 월 이동, 위로 밀어 일정 목록, 아래로 밀어 달력 펼치기.");
  }

  void display(
      YearMonth month,
      JSONObject user,
      Map<String, JSONObject> events,
      String category,
      boolean mine,
      java.util.function.BiConsumer<LocalDate, List<Entry>> select) {
    this.month = month;
    this.user = user;
    this.select = select;
    int offset = month.atDay(1).getDayOfWeek().getValue() % 7;
    first = month.atDay(1).minusDays(offset);
    count = (offset + month.lengthOfMonth() + 6) / 7 * 7;
    items.clear();
    for (int i = 0; i < count; i++) items.add(new ArrayList<>());
    for (Map.Entry<String, JSONObject> item : events.entrySet()) {
      JSONObject e = item.getValue();
      if ((mine && e.optLong("owner") != user.optLong("id"))
          || (!category.equals("all") && !category.equals(e.optString("category")))) continue;
      for (LocalDate[] span : calendar.spans(e, month.getYear()))
        for (int i = 0; i < count; i++) {
          LocalDate day = first.plusDays(i);
          if (day.isBefore(span[0])
              || day.isAfter(span[1])
              || (e.optString("category").equals("work")
                  && !span[0].equals(span[1])
                  && !NativeCalendar.weekday(day))) continue;
          items.get(i).add(new Entry(item.getKey(), e, span[0], span[1]));
        }
    }
    for (List<Entry> entries : items)
      entries.sort(Comparator.comparing(e -> e.event.optString("clock")));
    invalidate();
  }

  private float dp(float n) {
    return n * getResources().getDisplayMetrics().density;
  }

  private void text(
      Canvas canvas, String text, float x, float y, float size, int color, float width) {
    paint.setColor(color);
    paint.setTextSize(dp(size));
    paint.setTypeface(Typeface.DEFAULT);
    String fitted =
        android.text.TextUtils.ellipsize(
                text,
                new android.text.TextPaint(paint),
                width,
                android.text.TextUtils.TruncateAt.END)
            .toString();
    canvas.drawText(fitted, x, y, paint);
  }

  @Override
  protected void onDraw(Canvas canvas) {
    super.onDraw(canvas);
    if (first == null) return;
    if (previousMonth != null) {
      int frame = canvas.save();
      canvas.clipRect(0, 0, getWidth(), getHeight());
      canvas.drawBitmap(previousMonth, -monthDirection * monthProgress * getWidth(), 0, null);
      canvas.translate(monthDirection * (1 - monthProgress) * getWidth(), 0);
      drawMonth(canvas);
      canvas.restoreToCount(frame);
    } else drawMonth(canvas);
  }

  private void drawMonth(Canvas canvas) {
    float width = getWidth() / 7f, header = dp(22), height = (getHeight() - header) / (count / 7f);
    for (int col = 0; col < 7; col++)
      text(
          canvas,
          new String[] {"일", "월", "화", "수", "목", "금", "토"}[col],
          col * width + dp(5),
          dp(15),
          11,
          col == 6 ? colorSaturday : col == 0 ? colorRed : colorAccent,
          width - dp(5));
    for (int i = 0; i < count; i++) {
      LocalDate day = first.plusDays(i);
      float left = i % 7 * width, top = header + i / 7 * height;
      int layer =
          canvas.saveLayerAlpha(
              left, top, left + width, top + height, YearMonth.from(day).equals(month) ? 255 : 140);
      String holiday = calendar.holiday(day);
      String shiftTeam = user.optString("shift_team", "A");
      boolean shiftOn = user.optInt("shift_on", 1) != 0;
      boolean teamCActive = ShiftTeamC.isTeam(shiftTeam) && ShiftTeamC.isEnabled(getContext());
      ShiftTeamC.Info cInfo = shiftOn && teamCActive ? ShiftTeamC.forDate(day, shiftTeam) : null;
      String shift =
          ShiftTeamC.isTeam(shiftTeam) ? "" : WidgetSummary.shift(day, shiftTeam, shiftOn);
      if (shift.contains(" ")) shift = shift.substring(shift.indexOf(' ') + 1);
      boolean red = day.getDayOfWeek() == java.time.DayOfWeek.SUNDAY || !holiday.isEmpty();
      int cellColor =
          red
              ? colorHolidayCell
              : cInfo != null
                  ? (cInfo.slot == 1
                      ? colorC1Cell
                      : cInfo.slot == 2 ? colorC2Cell : colorC3Cell)
                  : shift.equals("야간")
                      ? colorNightCell
                      : shift.equals("주간") ? colorDayCell : colorSurface;
      paint.setColor(cellColor);
      float inset = dp(1.5f);
      float cellRadius = dp(8);
      cellRect.set(left + inset, top + inset, left + width - inset, top + height - inset);
      cellClip.reset();
      cellClip.addRoundRect(cellRect, cellRadius, cellRadius, Path.Direction.CW);
      canvas.clipPath(cellClip);
      canvas.drawRoundRect(cellRect, cellRadius, cellRadius, paint);
      if (compact && day.equals(selected)) {
        paint.setColor(colorSelection);
        canvas.drawRoundRect(cellRect, cellRadius, cellRadius, paint);
      }
      paint.setStyle(Paint.Style.STROKE);
      paint.setStrokeWidth(dp(day.equals(LocalDate.now()) ? 2 : 0.75f));
      paint.setColor(day.equals(LocalDate.now()) ? colorTodayLine : colorLine);
      canvas.drawRoundRect(cellRect, cellRadius, cellRadius, paint);
      paint.setStyle(Paint.Style.FILL);
      String dayNum = String.valueOf(day.getDayOfMonth());
      text(
          canvas,
          dayNum,
          left + dp(5),
          top + dp(17),
          14,
          red ? colorRed : day.getDayOfWeek() == DayOfWeek.SATURDAY ? colorSaturday : colorInk,
          width - dp(8));
      paint.setTextSize(dp(14));
      float numberWidth = paint.measureText(dayNum);
      boolean wide = width >= dp(116);
      float shiftBoxRight = left + width - dp(3);
      float shiftMaxWidth = Math.max(dp(18), width - numberWidth - dp(10));
      float shiftWidth = 0;
      if (cInfo != null) {
        if (wide) {
          float abSp = 7.5f;
          float mainSp = 8f;
          paint.setTextSize(dp(abSp));
          float abWidth =
              Math.max(paint.measureText(cInfo.teamALabel), paint.measureText(cInfo.teamBLabel));
          paint.setTextSize(dp(mainSp));
          float mainWidth = paint.measureText(cInfo.shortLabel);
          float gap = dp(5);
          float abMaxWidth = Math.min(abWidth + dp(2), shiftMaxWidth);
          paint.setTextAlign(Paint.Align.RIGHT);
          text(canvas, cInfo.teamALabel, shiftBoxRight, top + dp(11), abSp, colorSecondary, abMaxWidth);
          text(canvas, cInfo.teamBLabel, shiftBoxRight, top + dp(20), abSp, colorSecondary, abMaxWidth);
          float mainRight = shiftBoxRight - abMaxWidth - gap;
          float mainMaxWidth = Math.max(0, shiftMaxWidth - abMaxWidth - gap);
          if (mainMaxWidth > dp(6)) {
            text(canvas, cInfo.shortLabel, mainRight, top + dp(11), mainSp, colorSecondary, mainMaxWidth);
          }
          paint.setTextAlign(Paint.Align.LEFT);
          shiftWidth = Math.min(shiftMaxWidth, abMaxWidth + gap + mainWidth);
        } else {
          float mainSp = width < dp(56) ? 6.5f : 7f;
          float abSp = width < dp(56) ? 6f : 6.5f;
          float row1Y = top + dp(25);
          float row2Y = top + dp(33);
          float mainMaxWidth = Math.max(dp(10), width * 0.34f);
          float abMaxWidth = Math.max(dp(16), width - mainMaxWidth - dp(8));
          text(canvas, cInfo.shortLabel, left + dp(4), row1Y, mainSp, colorSecondary, mainMaxWidth);
          paint.setTextAlign(Paint.Align.RIGHT);
          text(canvas, cInfo.teamALabel, shiftBoxRight, row1Y, abSp, colorSecondary, abMaxWidth);
          text(canvas, cInfo.teamBLabel, shiftBoxRight, row2Y, abSp, colorSecondary, abMaxWidth);
          paint.setTextAlign(Paint.Align.LEFT);
        }
      } else if (!shift.isEmpty()) {
        float shiftSp = shift.length() > 3 && width < dp(68) ? 7f : 8f;
        paint.setTextSize(dp(shiftSp));
        shiftWidth = Math.min(shiftMaxWidth, paint.measureText(shift));
        paint.setTextAlign(Paint.Align.RIGHT);
        text(canvas, shift, shiftBoxRight, top + dp(13), shiftSp, colorSecondary, shiftMaxWidth);
        paint.setTextAlign(Paint.Align.LEFT);
      }
      String moon = calendar.lunar(day).replace("(음 ", "(");
      boolean moonTopRow = wide || cInfo != null;
      float moonX = left + (moonTopRow ? dp(8) + numberWidth : dp(4));
      float baseline = top + dp(wide ? 16 : cInfo != null ? 15 : 29);
      float right =
          left + width - (wide && (cInfo != null || !shift.isEmpty()) ? shiftWidth + dp(6) : dp(4));
      text(canvas, moon, moonX, baseline, 8, colorMoon, Math.max(0, right - moonX));
      if (!holiday.isEmpty()) {
        float from = moonX + paint.measureText(moon) + (moon.isEmpty() ? 0 : dp(2));
        float space = right - from;
        if (space > 0) {
          paint.setTextAlign(Paint.Align.CENTER);
          text(canvas, holiday, from + space / 2, baseline, 8, colorHolidayLabel, space);
          paint.setTextAlign(Paint.Align.LEFT);
        }
      }
      float start = top + dp(wide ? (cInfo != null ? 24 : 23) : (cInfo != null ? 37 : 34));
      int capacity = Math.max(0, (int) ((top + height - start) / dp(20)) - 1);
      List<Entry> entries = items.get(i);
      for (int n = 0; n < Math.min(capacity, entries.size()); n++) {
        Entry entry = entries.get(n);
        JSONObject e = entry.event;
        float y = start + n * dp(20);
        paint.setColor(WidgetEvents.color(e.optString("color")));
        canvas.drawRoundRect(
            left + dp(3), y, left + width - dp(3), y + dp(18), dp(5), dp(5), paint);
        String progress = entry.progress(day);
        paint.setTextSize(dp(9));
        float progressWidth = paint.measureText(progress);
        String label =
            e.optString("clock")
                + (e.optString("clock").isEmpty() ? "" : " ")
                + e.optString("title");
        text(
            canvas,
            label,
            left + dp(4),
            y + dp(13),
            9,
            Color.WHITE,
            Math.max(0, width - dp(8) - progressWidth));
        if (!progress.isEmpty())
          text(
              canvas,
              progress,
              left + width - dp(3) - progressWidth,
              y + dp(13),
              9,
              Color.WHITE,
              progressWidth + 1);
      }
      if (entries.size() > capacity)
        text(
            canvas,
            "+" + (entries.size() - capacity) + "개",
            left + dp(4),
            top + height - dp(5),
            10,
            colorAccent,
            width - dp(8));
      canvas.restoreToCount(layer);
    }
  }

  @Override
  public boolean onTouchEvent(MotionEvent event) {
    switch (event.getActionMasked()) {
      case MotionEvent.ACTION_DOWN:
        downX = event.getX();
        downY = event.getY();
        tracking = true;
        moved = false;
        return true;
      case MotionEvent.ACTION_POINTER_DOWN:
      case MotionEvent.ACTION_CANCEL:
        tracking = false;
        return true;
      case MotionEvent.ACTION_MOVE:
        if (Math.hypot(event.getX() - downX, event.getY() - downY)
            > ViewConfiguration.get(getContext()).getScaledTouchSlop()) moved = true;
        return true;
      case MotionEvent.ACTION_UP:
        if (!tracking || first == null) return true;
        tracking = false;
        float dx = event.getX() - downX, dy = event.getY() - downY;
        float threshold =
            Math.max(dp(48), ViewConfiguration.get(getContext()).getScaledTouchSlop() * 3);
        if (Math.abs(dx) >= threshold && Math.abs(dx) > Math.abs(dy) * 1.25f) {
          moveMonth.accept(dx < 0 ? 1 : -1);
          return true;
        }
        if (Math.abs(dy) >= threshold && Math.abs(dy) > Math.abs(dx) * 1.25f) {
          collapse.accept(dy < 0);
          return true;
        }
        if (monthAnimator != null) return true;
        if (moved || Math.hypot(dx, dy) > ViewConfiguration.get(getContext()).getScaledTouchSlop())
          return true;
        float header = dp(22);
        if (event.getX() < 0
            || event.getX() >= getWidth()
            || event.getY() < header
            || event.getY() >= getHeight()) return true;
        int column = (int) (event.getX() / (getWidth() / 7f));
        int row = (int) ((event.getY() - header) / ((getHeight() - header) / (count / 7f)));
        int index = row * 7 + column;
        if (index >= 0 && index < count) select.accept(first.plusDays(index), items.get(index));
        performClick();
        return true;
      default:
        return true;
    }
  }

  @Override
  public boolean performClick() {
    super.performClick();
    return true;
  }
}
