package org.famical.calendar;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.YearMonth;
import java.time.temporal.ChronoUnit;
import java.util.Locale;
import java.util.function.Predicate;

final class WidgetSummary {
    // Day shift 07:10-15:55, night shift 15:55-00:35 the next day.
    static final LocalTime DAY_START = LocalTime.of(7, 10);
    static final LocalTime SHIFT_CHANGE = LocalTime.of(15, 55);
    static final LocalTime NIGHT_END = LocalTime.of(0, 35);

    static boolean nightShift(LocalDate date, String team) {
        long weeks=Math.floorDiv(ChronoUnit.DAYS.between(LocalDate.of(2026,11,16),date),7);
        boolean night=Math.floorMod(weeks,2)==0;
        if ("B".equals(team)) night=!night;
        return night;
    }
    static String shift(LocalDate date, String team, boolean enabled) {
        if (!enabled || date.getDayOfWeek()==DayOfWeek.SUNDAY) return "";
        if ("none".equals(team)) return "주간";
        if (ShiftTeamC.isTeam(team)) return ShiftTeamC.widgetHeader(date, team);
        return team+"조 "+(nightShift(date,team)?"야간":"주간");
    }
    private static boolean weekday(LocalDate date) {
        return date.getDayOfWeek().getValue() <= DayOfWeek.FRIDAY.getValue();
    }
    static boolean isWorkTime(LocalDateTime now, String team, boolean enabled) {
        return isWorkTime(now, team, enabled, date -> false);
    }
    /**
     * Whether {@code now} falls inside a shift on a working day. Weekends and
     * holidays/company closures are off, except that a night shift started on
     * the previous working day still runs until 00:35 into the holiday.
     */
    static boolean isWorkTime(LocalDateTime now, String team, boolean enabled,
                              Predicate<LocalDate> holiday) {
        LocalDate today = now.toLocalDate();
        LocalTime time = now.toLocalTime();
        if (!enabled || "none".equals(team) || ShiftTeamC.isTeam(team)) {
            return weekday(today) && !holiday.test(today)
                    && !time.isBefore(DAY_START) && time.isBefore(SHIFT_CHANGE);
        }
        LocalDate yesterday = today.minusDays(1);
        if (weekday(yesterday) && !holiday.test(yesterday)
                && nightShift(yesterday, team) && time.isBefore(NIGHT_END)) return true;
        if (!weekday(today) || holiday.test(today)) return false;
        return nightShift(today, team)
                ? !time.isBefore(SHIFT_CHANGE)
                : !time.isBefore(DAY_START) && time.isBefore(SHIFT_CHANGE);
    }
    /** Next daily switch boundary (00:35, 07:10 or 15:55) strictly after {@code now}. */
    static LocalDateTime nextBoundary(LocalDateTime now) {
        for (LocalTime boundary : new LocalTime[] {NIGHT_END, DAY_START, SHIFT_CHANGE}) {
            LocalDateTime candidate = LocalDateTime.of(now.toLocalDate(), boundary);
            if (candidate.isAfter(now)) return candidate;
        }
        return LocalDateTime.of(now.toLocalDate().plusDays(1), NIGHT_END);
    }
    static String monthGrid(LocalDate today) {
        YearMonth month=YearMonth.from(today);int offset=month.atDay(1).getDayOfWeek().getValue()%7;
        StringBuilder text=new StringBuilder("일 월 화 수 목 금 토\n");
        for(int i=0;i<offset;i++) text.append("   ");
        for(int day=1;day<=month.lengthOfMonth();day++) {
            text.append(String.format(Locale.ROOT,"%2d ",day));
            if((offset+day)%7==0 && day<month.lengthOfMonth()) text.append('\n');
        }
        return text.toString();
    }
    static boolean occursToday(String start,String end,LocalDate today) {
        String stamp=today.toString();return start.compareTo(stamp)<=0 && end.compareTo(stamp)>=0;
    }
}
