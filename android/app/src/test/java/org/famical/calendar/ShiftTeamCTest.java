package org.famical.calendar;

import static org.junit.Assert.*;

import java.time.LocalDate;
import org.junit.Test;

public class ShiftTeamCTest {
    @Test
    public void rotatesThreeShiftsWithCompanionBTeamOnlyIn2027() {
        // 2027-01-04 ~ 2027-01-10: 3직 (B야간), Sunday excluded
        ShiftTeamC.Info w1Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 4));
        assertNotNull(w1Mon);
        assertEquals(3, w1Mon.slot);
        assertEquals("3직(B야간)", w1Mon.label);
        assertEquals("C조 3직(B야간)", WidgetSummary.shift(LocalDate.of(2027, 1, 4), "C", true));

        ShiftTeamC.Info w1Sat = ShiftTeamC.forDate(LocalDate.of(2027, 1, 9));
        assertNotNull(w1Sat);
        assertEquals("3직(B야간)", w1Sat.label);
        assertNull(ShiftTeamC.forDate(LocalDate.of(2027, 1, 10))); // Sunday

        // 2027-01-11 ~ 2027-01-17: 2직 (B주간)
        ShiftTeamC.Info w2Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 11));
        assertNotNull(w2Mon);
        assertEquals(2, w2Mon.slot);
        assertEquals("2직(B주간)", w2Mon.label);

        // 2027-01-18 ~ 2027-01-24: 1직 (B야간)
        ShiftTeamC.Info w3Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 18));
        assertNotNull(w3Mon);
        assertEquals(1, w3Mon.slot);
        assertEquals("1직(B야간)", w3Mon.label);

        // 2027-01-25 ~ 2027-01-31: 3직 (B주간)
        ShiftTeamC.Info w4Mon = ShiftTeamC.forDate(LocalDate.of(2027, 1, 25));
        assertNotNull(w4Mon);
        assertEquals(3, w4Mon.slot);
        assertEquals("3직(B주간)", w4Mon.label);

        // Outside 2027-01-04 .. 2027-12-31
        assertNull(ShiftTeamC.forDate(LocalDate.of(2026, 12, 31)));
        assertNull(ShiftTeamC.forDate(LocalDate.of(2027, 1, 1)));
        assertNull(ShiftTeamC.forDate(LocalDate.of(2027, 1, 3)));
        assertNotNull(ShiftTeamC.forDate(LocalDate.of(2027, 12, 31)));
        assertNull(ShiftTeamC.forDate(LocalDate.of(2028, 1, 3)));
        assertEquals("", WidgetSummary.shift(LocalDate.of(2028, 1, 3), "C", true));
    }
}
