package org.famical.calendar;

import static org.junit.Assert.*;

import java.time.LocalDate;
import org.junit.Test;

public class ShiftTeamCTest {
    @Test
    public void rotatesThreeShiftsWithCompanionABTeamOnlyIn2027() {
        // 2027-01-04 ~ 2027-01-09: 3직 (A조 주간 / B조 야간), Sunday excluded
        ShiftTeamC.Info w1Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 4));
        assertNotNull(w1Mon);
        assertEquals(3, w1Mon.slot);
        assertEquals("3직", w1Mon.shortLabel);
        assertEquals("A조 주간", w1Mon.teamALabel);
        assertEquals("B조 야간", w1Mon.teamBLabel);
        assertEquals("3직 A조 주간 / B조 야간", w1Mon.label);
        assertEquals("3교대 C조 3직 A조 주간 / B조 야간", WidgetSummary.shift(LocalDate.of(2027, 1, 4), "C", true));

        ShiftTeamC.Info w1Sat = ShiftTeamC.forDate(LocalDate.of(2027, 1, 9));
        assertNotNull(w1Sat);
        assertEquals("3직 A조 주간 / B조 야간", w1Sat.label);
        assertNull(ShiftTeamC.forDate(LocalDate.of(2027, 1, 10))); // Sunday

        // 2027-01-11 ~ 2027-01-16: 2직 (A조 야간 / B조 주간)
        ShiftTeamC.Info w2Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 11));
        assertNotNull(w2Mon);
        assertEquals(2, w2Mon.slot);
        assertEquals("2직", w2Mon.shortLabel);
        assertEquals("A조 야간", w2Mon.teamALabel);
        assertEquals("B조 주간", w2Mon.teamBLabel);
        assertEquals("2직 A조 야간 / B조 주간", w2Mon.label);

        ShiftTeamC.Info w2Sat = ShiftTeamC.forDate(LocalDate.of(2027, 1, 16));
        assertNotNull(w2Sat);
        assertEquals("2직 A조 야간 / B조 주간", w2Sat.label);

        // 2027-01-18 ~ 2027-01-23: 1직 (A조 주간 / B조 야간)
        ShiftTeamC.Info w3Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 18));
        assertNotNull(w3Mon);
        assertEquals(1, w3Mon.slot);
        assertEquals("1직", w3Mon.shortLabel);
        assertEquals("A조 주간", w3Mon.teamALabel);
        assertEquals("B조 야간", w3Mon.teamBLabel);
        assertEquals("1직 A조 주간 / B조 야간", w3Mon.label);

        // 2027-01-25 ~ 2027-01-30: 3직 (A조 야간 / B조 주간)
        ShiftTeamC.Info w4Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 25));
        assertNotNull(w4Mon);
        assertEquals(3, w4Mon.slot);
        assertEquals("3직", w4Mon.shortLabel);
        assertEquals("A조 야간", w4Mon.teamALabel);
        assertEquals("B조 주간", w4Mon.teamBLabel);
        assertEquals("3직 A조 야간 / B조 주간", w4Mon.label);

        // C1 (3교대 A조 · 1직 시작): 1직 -> 3직 -> 2직 -> 1직
        assertEquals("1직 A조 주간 / B조 야간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 4), "C1").label);
        assertEquals("3직 A조 야간 / B조 주간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 11), "C1").label);
        assertEquals("2직 A조 주간 / B조 야간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 18), "C1").label);
        assertEquals("1직 A조 야간 / B조 주간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 25), "C1").label);
        assertEquals("3교대 A조 1직 A조 주간 / B조 야간", WidgetSummary.shift(LocalDate.of(2027, 1, 4), "C1", true));

        // C2 (3교대 B조 · 2직 시작): 2직 -> 1직 -> 3직 -> 2직
        assertEquals("2직 A조 주간 / B조 야간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 4), "C2").label);
        assertEquals("1직 A조 야간 / B조 주간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 11), "C2").label);
        assertEquals("3직 A조 주간 / B조 야간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 18), "C2").label);
        assertEquals("2직 A조 야간 / B조 주간", ShiftTeamC.forDate(LocalDate.of(2027, 1, 25), "C2").label);
        assertEquals("3교대 B조 2직 A조 주간 / B조 야간", WidgetSummary.shift(LocalDate.of(2027, 1, 4), "C2", true));

        // Outside 2027-01-04 .. 2027-12-31
        assertNull(ShiftTeamC.forDate(LocalDate.of(2026, 12, 31)));
        assertNull(ShiftTeamC.forDate(LocalDate.of(2027, 1, 1)));
        assertNull(ShiftTeamC.forDate(LocalDate.of(2027, 1, 3)));
        assertNotNull(ShiftTeamC.forDate(LocalDate.of(2027, 12, 31)));
        assertNull(ShiftTeamC.forDate(LocalDate.of(2028, 1, 3)));
        assertEquals("", WidgetSummary.shift(LocalDate.of(2028, 1, 3), "C", true));
        assertEquals("", WidgetSummary.shift(LocalDate.of(2028, 1, 3), "C1", true));
        assertEquals("", WidgetSummary.shift(LocalDate.of(2028, 1, 3), "C2", true));
    }
}
