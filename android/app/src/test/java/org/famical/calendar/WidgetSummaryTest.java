package org.famical.calendar;
import org.junit.Test;
import static org.junit.Assert.*;
import java.time.LocalDate;
import java.time.LocalDateTime;
public class WidgetSummaryTest {
    @Test public void alternatesMondayAndSkipsWeekends() {
        assertEquals("A조 야간",WidgetSummary.shift(LocalDate.of(2026,11,17),"A",true));
        assertEquals("A조 주간",WidgetSummary.shift(LocalDate.of(2026,11,23),"A",true));
        assertEquals("B조 야간",WidgetSummary.shift(LocalDate.of(2026,11,23),"B",true));
        assertEquals("A조 야간",WidgetSummary.shift(LocalDate.of(2026,11,21),"A",true));
        assertEquals("",WidgetSummary.shift(LocalDate.of(2026,11,17),"A",false));
    }
    @Test public void workTimeFollowsDayAndNightShiftHours() {
        // 2026-11-23 is an A조 day week, 2026-11-17 an A조 night week.
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,7,9),"A",true));
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,7,10),"A",true));
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,15,54),"A",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,15,55),"A",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,17,15,54),"A",true));
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,17,15,55),"A",true));
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,18,0,34),"A",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,18,0,35),"A",true));
        // Friday night runs into Saturday 00:35, then the weekend is off.
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,21,0,34),"A",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,21,0,35),"A",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,21,16,0),"A",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,22,10,0),"A",true));
        // B조 is the opposite week; no-shift accounts use day hours on weekdays.
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,17,10,0),"B",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,17,16,0),"B",true));
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,10,0),"none",true));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,21,10,0),"none",true));
        assertEquals(LocalDateTime.of(2026,11,23,15,55),
                WidgetSummary.nextBoundary(LocalDateTime.of(2026,11,23,10,0)));
        assertEquals(LocalDateTime.of(2026,11,24,0,35),
                WidgetSummary.nextBoundary(LocalDateTime.of(2026,11,23,15,55)));
    }
    @Test public void holidaysAndCompanyClosuresAreOff() {
        java.util.function.Predicate<LocalDate> holiday =
                date -> date.equals(LocalDate.of(2026,11,18))
                        || date.equals(LocalDate.of(2026,11,23));
        // A조 night week: the shift started 11-17 still ends 11-18 00:35,
        // but no new night shift starts on the 11-18 holiday.
        assertTrue(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,18,0,34),"A",true,holiday));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,18,0,35),"A",true,holiday));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,18,16,0),"A",true,holiday));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,19,0,34),"A",true,holiday));
        // A조 day week holiday and no-shift accounts are off all day.
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,10,0),"A",true,holiday));
        assertFalse(WidgetSummary.isWorkTime(LocalDateTime.of(2026,11,23,10,0),"none",true,holiday));
    }
    @Test public void calendarKeepsAllDatesAndWeekBoundaries() {
        String november=WidgetSummary.monthGrid(LocalDate.of(2026,11,17));
        assertTrue(november.startsWith("일 월 화 수 목 금 토\n 1  2  3  4  5  6  7 \n"));assertTrue(november.endsWith("29 30 "));
        String leap=WidgetSummary.monthGrid(LocalDate.of(2028,2,1));assertTrue(leap.contains("29 "));
    }
    @Test public void includesBothEndsOfMultiDayEvents() {
        assertTrue(WidgetSummary.occursToday("2026-11-17","2026-11-20",LocalDate.of(2026,11,17)));
        assertTrue(WidgetSummary.occursToday("2026-11-17","2026-11-20",LocalDate.of(2026,11,20)));
        assertFalse(WidgetSummary.occursToday("2026-11-17","2026-11-20",LocalDate.of(2026,11,21)));
    }
}
