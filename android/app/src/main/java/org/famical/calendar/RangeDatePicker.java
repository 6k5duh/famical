package org.famical.calendar;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.time.LocalDate;
import java.util.Locale;

/** Two-step range selection. Write the editor fields only after the end is chosen. */
final class RangeDatePicker {
  private final Activity activity;
  private final EditText start, end;
  private final boolean lunar, leap;
  private final NativeCalendar calendar;
  private final NumberPicker year, month, day;
  private final LinearLayout dates;
  private final AlertDialog dialog;
  private final String basis;
  private boolean choosingEnd, updating;
  private String pendingStart;
  private LocalDate minimum, first;
  private int length;

  static void open(
      Activity activity,
      EditText start,
      EditText end,
      boolean endOnly,
      boolean lunar,
      boolean leap) {
    new RangeDatePicker(activity, start, end, endOnly, lunar, leap).show();
  }

  private RangeDatePicker(
      Activity activity,
      EditText start,
      EditText end,
      boolean endOnly,
      boolean lunar,
      boolean leap) {
    this.activity = activity;
    this.start = start;
    this.end = end;
    this.lunar = lunar;
    this.leap = leap;
    choosingEnd = endOnly;
    basis = lunar ? (leap ? "음력 윤달" : "음력") : "양력";
    calendar = NativeCalendar.get(activity);
    if (endOnly) minimum = convert(start.getText().toString());
    LinearLayout content = new LinearLayout(activity);
    content.setOrientation(LinearLayout.VERTICAL);
    LinearLayout wheels = new LinearLayout(activity);
    wheels.setGravity(Gravity.CENTER);
    content.addView(wheels);
    year = wheel(wheels, "년", 1900, lunar ? 2050 : 2099);
    month = wheel(wheels, "월", 1, 12);
    day = wheel(wheels, "일", 1, 31);
    dates = new LinearLayout(activity);
    dates.setOrientation(LinearLayout.VERTICAL);
    content.addView(dates);
    ScrollView scroll = new ScrollView(activity);
    scroll.addView(content);
    dialog =
        new AlertDialog.Builder(activity)
            .setView(scroll)
            .setPositiveButton("선택", null)
            .setNegativeButton("취소", null)
            .setNeutralButton(
                "숫자 입력",
                (d, w) -> {
                  if (pendingStart != null) {
                    start.setText(pendingStart);
                    if (!allowed(convert(end.getText().toString()))) end.setText(pendingStart);
                  }
                  d.dismiss();
                  EditText target = choosingEnd ? end : start;
                  target.setFocusableInTouchMode(true);
                  target.requestFocus();
                  target.selectAll();
                  target.post(
                      () ->
                          ((InputMethodManager)
                                  activity.getSystemService(Context.INPUT_METHOD_SERVICE))
                              .showSoftInput(target, InputMethodManager.SHOW_IMPLICIT));
                })
            .create();
  }

  private NumberPicker wheel(LinearLayout row, String unit, int min, int max) {
    NumberPicker picker = new NumberPicker(activity);
    picker.setMinValue(min);
    picker.setMaxValue(max);
    picker.setWrapSelectorWheel(false);
    picker.setContentDescription(unit);
    picker.setFormatter(value -> value + unit);
    picker.setDescendantFocusability(NumberPicker.FOCUS_BLOCK_DESCENDANTS);
    picker.setOnValueChangedListener(
        (p, old, value) -> {
          if (!updating) refresh();
        });
    row.addView(picker, new LinearLayout.LayoutParams(0, -2, 1));
    return picker;
  }

  private String stamp(int n) {
    return String.format(Locale.ROOT, "%04d-%02d-%02d", year.getValue(), month.getValue(), n);
  }

  private LocalDate convert(String value) {
    try {
      return calendar.convert(NativeCalendar.normalize(value), lunar, leap);
    } catch (RuntimeException e) {
      return null;
    }
  }

  private void show() {
    dialog.show();
    int maxWidth = Math.round(380 * activity.getResources().getDisplayMetrics().density);
    android.view.Window window = dialog.getWindow();
    if (window != null) {
      int availableWidth = activity.getWindow().getDecorView().getWidth();
      if (availableWidth > maxWidth)
        window.setLayout(maxWidth, android.view.ViewGroup.LayoutParams.WRAP_CONTENT);
    }
    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> select(day.getValue()));
    load(choosingEnd ? end.getText().toString() : start.getText().toString());
  }

  private void load(String value) {
    if (minimum != null && !allowed(convert(value)))
      value = pendingStart != null ? pendingStart : start.getText().toString();
    String normalized = NativeCalendar.normalize(value);
    if (!normalized.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) normalized = LocalDate.now().toString();
    updating = true;
    year.setValue(Integer.parseInt(normalized.substring(0, 4)));
    month.setValue(Integer.parseInt(normalized.substring(5, 7)));
    day.setMaxValue(31);
    day.setValue(Integer.parseInt(normalized.substring(8)));
    updating = false;
    refresh();
  }

  private boolean allowed(LocalDate date) {
    return date != null
        && (minimum == null || (!date.isBefore(minimum) && !date.isAfter(minimum.plusDays(365))));
  }

  private void refresh() {
    first = convert(stamp(1));
    length = 0;
    if (first != null) {
      if (!lunar) length = first.lengthOfMonth();
      else for (int n = 1; n <= 30 && convert(stamp(n)) != null; n++) length = n;
    }
    updating = true;
    day.setMaxValue(Math.max(1, length));
    day.setValue(Math.min(day.getValue(), Math.max(1, length)));
    updating = false;
    day.setEnabled(length > 0);
    dialog.setTitle((choosingEnd ? "종료일" : "시작일") + " 선택 · " + basis);
    dialog
        .getButton(AlertDialog.BUTTON_POSITIVE)
        .setEnabled(allowed(convert(stamp(day.getValue()))));
    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setText(choosingEnd ? "완료" : "다음");
    dates.removeAllViews();
    if (length == 0) {
      TextView empty = new TextView(activity);
      empty.setText("이 해와 달에는 선택할 날짜가 없습니다.");
      empty.setGravity(Gravity.CENTER);
      dates.addView(empty);
      return;
    }
    LinearLayout row = new LinearLayout(activity);
    dates.addView(row);
    for (String label : new String[] {"일", "월", "화", "수", "목", "금", "토"}) {
      TextView text = new TextView(activity);
      text.setGravity(Gravity.CENTER);
      text.setText(label);
      row.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
    }
    int offset = first.getDayOfWeek().getValue() % 7;
    for (int i = 0; i < ((offset + length + 6) / 7) * 7; i++) {
      if (i % 7 == 0) {
        row = new LinearLayout(activity);
        dates.addView(row);
      }
      int n = i - offset + 1;
      if (n < 1 || n > length) {
        row.addView(new View(activity), new LinearLayout.LayoutParams(0, 1, 1));
        continue;
      }
      Button button = new Button(activity, null, android.R.attr.borderlessButtonStyle);
      button.setPadding(0, 0, 0, 0);
      button.setMinWidth(0);
      button.setMinimumWidth(0);
      button.setText(String.valueOf(n));
      button.setContentDescription(stamp(n));
      float density = activity.getResources().getDisplayMetrics().density;
      int inset = Math.round(2 * density);
      android.graphics.drawable.GradientDrawable shape =
          new android.graphics.drawable.GradientDrawable();
      shape.setCornerRadius(12 * density);
      if (n == day.getValue()) {
        shape.setColor(activity.getColor(R.color.calendar_picked_day));
      } else {
        shape.setColor(android.graphics.Color.TRANSPARENT);
      }
      android.graphics.drawable.GradientDrawable mask =
          new android.graphics.drawable.GradientDrawable();
      mask.setCornerRadius(12 * density);
      mask.setColor(android.graphics.Color.WHITE);
      android.graphics.drawable.RippleDrawable ripple =
          new android.graphics.drawable.RippleDrawable(
              android.content.res.ColorStateList.valueOf(
                  activity.getColor(R.color.calendar_button_ripple)),
              shape,
              mask);
      button.setBackground(new android.graphics.drawable.InsetDrawable(ripple, inset));
      button.setEnabled(allowed(first.plusDays(n - 1)));
      button.setOnClickListener(v -> select(n));
      row.addView(button, new LinearLayout.LayoutParams(0, -2, 1));
    }
  }

  private void select(int n) {
    String value = stamp(n);
    LocalDate actual = convert(value);
    if (!allowed(actual)) return;
    if (!choosingEnd) {
      pendingStart = value;
      minimum = actual;
      choosingEnd = true;
      load(end.getText().toString());
    } else {
      if (pendingStart != null) start.setText(pendingStart);
      end.setText(value);
      dialog.dismiss();
    }
  }
}
