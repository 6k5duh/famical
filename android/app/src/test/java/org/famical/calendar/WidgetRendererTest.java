package org.famical.calendar;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import java.io.File;
import java.io.FileOutputStream;
import java.time.LocalDate;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class WidgetRendererTest {
    private View render(int width,int height,LocalDate date) {
        Context c=RuntimeEnvironment.getApplication();
        c.getSharedPreferences("famical",Context.MODE_PRIVATE).edit().putString("widget_day",date.toString()).putString("widget_lines","종일  가족 여행\n18:30  가족 식사")
            .putString("widget_month",java.time.YearMonth.from(date).toString())
            .putString("widget_month_events","[{\"day\":\"2026-11-17\",\"end_day\":\"2026-11-20\",\"color\":\"blue\"},{\"day\":\"2026-11-18\",\"end_day\":\"2026-11-18\",\"color\":\"rose\"},{\"day\":\"2026-11-19\",\"end_day\":\"2026-11-19\",\"color\":\"violet\",\"visibility\":\"private\"},{\"day\":\"2026-11-24\",\"end_day\":\"2026-11-26\",\"color\":\"sage\"}]").apply();
        FrameLayout parent=new FrameLayout(c);
        View view=WidgetRenderer.create(c,width,height,date,java.time.YearMonth.from(date),17,c.getSharedPreferences("famical",0).getString("widget_month_events","[]")).apply(c,parent);
        int w=Math.round(width*c.getResources().getDisplayMetrics().density),h=Math.round(height*c.getResources().getDisplayMetrics().density);
        view.measure(View.MeasureSpec.makeMeasureSpec(w,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(h,View.MeasureSpec.EXACTLY));
        view.layout(0,0,w,h);return view;
    }
    @Test public void headerIsLargerAndFooterMetadataIsHiddenAtAllSizes() {
        Context context=RuntimeEnvironment.getApplication();
        for(int width:new int[]{260,300,480}) {
            View view=render(width,400,LocalDate.of(2026,11,27));
            TextView title=view.findViewById(R.id.widget_title);
            assertEquals((width>=400?26:21)*context.getResources().getDisplayMetrics().scaledDensity,title.getTextSize(),0.1f);
            assertEquals(2,title.getMaxLines());
            assertEquals(width < 360 ? "2026년 11월 27일 (금)" : "2026년 11월 27일 금요일",title.getText().toString());
            for(int line=0;line<title.getLineCount();line++)assertEquals(0,title.getLayout().getEllipsisCount(line));
            TextView status=view.findViewById(R.id.widget_status);
            assertEquals("",status.getText().toString());
            assertEquals(View.INVISIBLE,status.getVisibility());
            assertEquals(View.VISIBLE,view.findViewById(R.id.widget_refresh).getVisibility());
        }
    }
    @Test public void saturdayIsBlueUnlessItIsAHolidayOrCompanyClosure() {
        Context context=RuntimeEnvironment.getApplication();
        NativeCalendar calendar=NativeCalendar.get(context);
        assertEquals(0xff245ea8,calendar.dateColor(LocalDate.of(2026,11,28),1,2));
        assertEquals(2,calendar.dateColor(LocalDate.of(2027,12,25),1,2));
        assertFalse(calendar.holiday(LocalDate.of(2027,1,2)).isEmpty());
        assertEquals(2,calendar.dateColor(LocalDate.of(2027,1,2),1,2));
        assertEquals(2,calendar.dateColor(LocalDate.of(2026,11,29),1,2));
        assertEquals(1,calendar.dateColor(LocalDate.of(2026,11,30),1,2));
        View normal=render(300,480,LocalDate.of(2026,11,28));
        assertEquals(0xff245ea8,((TextView)normal.findViewById(R.id.day_27)).getCurrentTextColor());
        View holiday=render(300,480,LocalDate.of(2027,1,2));
        assertEquals(0xffa6485b,((TextView)holiday.findViewById(R.id.day_6)).getCurrentTextColor());
    }
    @Test public void saturdayUsesShiftBackgroundAndSundayStaysWeekend() {
        View view=render(300,480,LocalDate.of(2026,11,17));
        assertTrue(countColor(view.findViewById(R.id.cell_20),0xfff7efbb)>0);
        assertTrue(countColor(view.findViewById(R.id.cell_27),0xffdce9d8)>0);
        assertTrue(countColor(view.findViewById(R.id.cell_21),0xfff3dfe1)>0);
        RuntimeEnvironment.getApplication().getSharedPreferences("famical",0).edit().putBoolean("widget_shift",false).apply();
        view=render(300,480,LocalDate.of(2026,11,17));
        assertTrue(countColor(view.findViewById(R.id.cell_20),0xfff6f5ef)>0);
    }
    @Test public void largeCalendarFillsWidgetInsteadOfLeavingBlankSpace() {
        Context c=RuntimeEnvironment.getApplication();
        assertNotEquals("A new layout ID must force launcher reinflation after the APK update",R.layout.calendar_widget_grid,WidgetRenderer.create(c,300,480,LocalDate.of(2026,11,17),java.time.YearMonth.of(2026,11),17,"[]").getLayoutId());
        View view=render(300,480,LocalDate.of(2026,11,17));
        View month=view.findViewById(R.id.widget_month);
        assertTrue("Calendar must fill most of the widget",month.getHeight()>view.getHeight()*0.55f);
        TextView first=view.findViewById(R.id.day_0),last=view.findViewById(R.id.day_6);
        View firstCell=view.findViewById(R.id.cell_0),lastCell=view.findViewById(R.id.cell_6);
        assertTrue("Day cells must fill the row",(lastCell.getRight()-firstCell.getLeft())>month.getWidth()*0.94f);
        assertEquals("1",first.getText().toString());assertEquals("17",((TextView)view.findViewById(R.id.day_16)).getText().toString());
        assertEquals(View.GONE,view.findViewById(R.id.week_5).getVisibility());
    }
    @Test public void resizingGrowsRowsAndKeepsFooterWithinBounds() {
        View small=render(260,300,LocalDate.of(2026,5,17)),large=render(480,600,LocalDate.of(2026,5,17));
        assertTrue(large.findViewById(R.id.day_6).getWidth()>small.findViewById(R.id.day_6).getWidth());
        assertTrue(large.findViewById(R.id.week_0).getHeight()>small.findViewById(R.id.week_0).getHeight());
        assertEquals(View.VISIBLE,small.findViewById(R.id.week_5).getVisibility());
        for(View view:new View[]{small,large}) {
            int[] root=new int[2],footer=new int[2];view.getLocationOnScreen(root);View refresh=view.findViewById(R.id.widget_refresh);refresh.getLocationOnScreen(footer);
            assertTrue("Refresh must stay inside widget",footer[1]+refresh.getHeight()<=root[1]+view.getHeight());
        }
    }
    @Test public void noSpannedStringOrMonospaceAlignmentIsRequired() {
        View view=render(260,260,LocalDate.of(2026,2,17));
        assertEquals(View.GONE,view.findViewById(R.id.widget_events).getVisibility());
        assertEquals(View.GONE,view.findViewById(R.id.week_4).getVisibility());
        assertEquals("28",((TextView)view.findViewById(R.id.day_27)).getText().toString());
    }
    @Test public void markersShowFutureDatesRangesAndMultipleEvents() {
        View view=render(300,480,LocalDate.of(2026,11,17));
        assertEquals(View.VISIBLE,view.findViewById(R.id.marker_16_0).getVisibility());
        assertEquals(View.VISIBLE,view.findViewById(R.id.marker_17_1).getVisibility());
        assertEquals(View.GONE,view.findViewById(R.id.marker_18_1).getVisibility());
        assertEquals(View.VISIBLE,view.findViewById(R.id.marker_25_0).getVisibility());
        assertEquals(View.INVISIBLE,view.findViewById(R.id.markers_26).getVisibility());
        assertEquals("Markers must not move the date baseline",view.findViewById(R.id.day_15).getHeight(),view.findViewById(R.id.day_16).getHeight());
        assertEquals(WidgetEvents.color("blue"),((android.graphics.drawable.ColorDrawable)view.findViewById(R.id.marker_16_0).getBackground()).getColor());
        Context c=RuntimeEnvironment.getApplication();c.getSharedPreferences("famical",Context.MODE_PRIVATE).edit().putBoolean("widget_private",true).apply();
        view=render(300,480,LocalDate.of(2026,11,17));
        assertEquals(View.VISIBLE,view.findViewById(R.id.marker_18_1).getVisibility());
    }
    @Test public void todayHasARedBorderAndRefreshPeriodIsOneHour() throws Exception {
        View view=render(300,480,LocalDate.of(2026,11,17));
        assertTrue("Today must render an actual red border",countColor(view.findViewById(R.id.cell_16),android.graphics.Color.parseColor("#E53935"))>0);
        assertEquals("Other dates must not have the today border",0,countColor(view.findViewById(R.id.cell_15),android.graphics.Color.parseColor("#E53935")));
        try(android.content.res.XmlResourceParser xml=RuntimeEnvironment.getApplication().getResources().getXml(R.xml.calendar_widget)) {
            while(xml.next()!=org.xmlpull.v1.XmlPullParser.START_TAG) { }
            assertEquals(3600000,xml.getAttributeIntValue("http://schemas.android.com/apk/res/android","updatePeriodMillis",0));
        }
    }
    @Test public void fullMonthCacheIsNotTruncatedByTheThreeTodayLines() throws Exception {
        org.json.JSONArray response=new org.json.JSONArray();
        for(int i=0;i<4;i++)response.put(new org.json.JSONObject().put("day","2026-11-17").put("title","today"+i));
        response.put(new org.json.JSONObject().put("day","2026-11-24").put("end_day","2026-11-26").put("title","future"));
        response.put(new org.json.JSONObject().put("day","2026-11-17").put("title","secret").put("visibility","private"));
        WidgetEvents.Snapshot snapshot=WidgetEvents.parse(response.toString(),LocalDate.of(2026,11,17),false);
        assertEquals(3,snapshot.todayLines.split("\n").length);assertFalse(snapshot.todayLines.contains("secret"));
        assertEquals(5,new org.json.JSONArray(snapshot.monthEvents).length());assertFalse(snapshot.monthEvents.contains("title"));
        assertEquals(3,WidgetEvents.monthColors(snapshot.monthEvents,java.time.YearMonth.of(2026,11),false).get(17).size());
        assertEquals(1,WidgetEvents.monthColors(snapshot.monthEvents,java.time.YearMonth.of(2026,11),false).get(26).size());
        assertTrue(WidgetEvents.monthColors(snapshot.monthEvents,java.time.YearMonth.of(2026,11),false).get(27).isEmpty());
    }
    @Test public void personalCategoryNeverAppearsOnHomeScreen() throws Exception {
        org.json.JSONObject event = new org.json.JSONObject().put("day", "2026-11-17")
            .put("title", "작성자 전용").put("category", "personal").put("visibility", "private");
        WidgetEvents.Snapshot snapshot = WidgetEvents.parse(new org.json.JSONArray().put(event).toString(),
            LocalDate.of(2026, 11, 17), true);
        assertEquals("[]", snapshot.monthEvents);
        assertFalse(snapshot.todayLines.contains("작성자 전용"));
    }
    @Test public void autoSwitchSplitsWorkAndPersonalLinesAndMarkers() throws Exception {
        org.json.JSONArray response=new org.json.JSONArray()
            .put(new org.json.JSONObject().put("day","2026-11-17").put("title","가족 식사").put("category","family"))
            .put(new org.json.JSONObject().put("day","2026-11-17").put("title","회사 회의").put("category","work"))
            .put(new org.json.JSONObject().put("day","2026-11-17").put("title","개인 약속").put("category","personal").put("visibility","private"))
            .put(new org.json.JSONObject().put("day","2026-11-17").put("title","비공개 가족").put("category","family").put("visibility","private"));
        WidgetEvents.Snapshot snapshot=WidgetEvents.parse(response.toString(),LocalDate.of(2026,11,17),false,true);
        assertTrue(snapshot.workLines.contains("가족 식사"));assertTrue(snapshot.workLines.contains("회사 회의"));
        assertFalse(snapshot.workLines.contains("개인 약속"));assertFalse(snapshot.workLines.contains("비공개 가족"));
        assertTrue(snapshot.offLines.contains("가족 식사"));assertTrue(snapshot.offLines.contains("개인 약속"));
        assertFalse(snapshot.offLines.contains("회사 회의"));assertFalse(snapshot.offLines.contains("비공개 가족"));
        assertEquals(2,WidgetEvents.monthColors(snapshot.monthEvents,java.time.YearMonth.of(2026,11),false,true,true).get(17).size());
        assertEquals(2,WidgetEvents.monthColors(snapshot.monthEvents,java.time.YearMonth.of(2026,11),false,true,false).get(17).size());
        assertFalse(snapshot.todayLines.contains("개인 약속"));
    }
    @Test public void personalLeaveKeywordSwitchesWidgetToPersonalAndFamily() throws Exception {
        for (String leaveTitle : new String[]{"정성대 휴가", "정성대 년차", "정성대 근속휴", "정성대 경조휴"}) {
            org.json.JSONArray response = new org.json.JSONArray()
                .put(new org.json.JSONObject().put("day", "2026-11-17").put("title", leaveTitle).put("category", "work").put("visibility", "private"))
                .put(new org.json.JSONObject().put("day", "2026-11-17").put("title", "회사 회의").put("category", "work").put("visibility", "shared"))
                .put(new org.json.JSONObject().put("day", "2026-11-17").put("title", "가족 식사").put("category", "family").put("visibility", "shared"))
                .put(new org.json.JSONObject().put("day", "2026-11-17").put("title", "병원 예약").put("category", "personal").put("visibility", "private"));
            // Works even when autoSwitch is off and private work events are hidden.
            WidgetEvents.Snapshot snapshot = WidgetEvents.parse(response.toString(), LocalDate.of(2026, 11, 17), false, false);
            assertTrue(WidgetEvents.hasPersonalLeave(snapshot.personalLeaveDays, LocalDate.of(2026, 11, 17)));
            assertTrue(snapshot.offLines.contains("가족 식사"));
            assertTrue(snapshot.offLines.contains("병원 예약"));
            assertFalse(snapshot.offLines.contains("회사 회의"));
            assertFalse(snapshot.offLines.contains(leaveTitle));
            // Renderer switches to 개인+가족 lines and hides work markers when widget_leave_days includes today.
            Context c = RuntimeEnvironment.getApplication();
            c.getSharedPreferences("famical", Context.MODE_PRIVATE).edit()
                .putBoolean("widget_auto_switch", false)
                .putBoolean("widget_private", false)
                .putString("widget_day", "2026-11-17")
                .putString("widget_lines", snapshot.todayLines)
                .putString("widget_lines_work", snapshot.workLines)
                .putString("widget_lines_off", snapshot.offLines)
                .putString("widget_leave_days", snapshot.personalLeaveDays)
                .putString("widget_month", "2026-11")
                .putString("widget_month_events", snapshot.monthEvents)
                .apply();
            View view = WidgetRenderer.create(c, 300, 480, LocalDate.of(2026, 11, 17), java.time.YearMonth.of(2026, 11), 19, snapshot.monthEvents).apply(c, new FrameLayout(c));
            String eventsText = ((TextView) view.findViewById(R.id.widget_events)).getText().toString();
            String shiftText = ((TextView) view.findViewById(R.id.widget_shift)).getText().toString();
            assertTrue(shiftText.contains("개인+가족"));
            assertTrue(eventsText.contains("가족 식사"));
            assertTrue(eventsText.contains("병원 예약"));
            assertFalse(eventsText.contains("회사 회의"));
        }
        // Personal-category leave event also triggers off-mode and appears in personal+family.
        org.json.JSONArray personalLeave = new org.json.JSONArray()
            .put(new org.json.JSONObject().put("day", "2026-11-17").put("title", "정성대 휴가").put("category", "personal").put("visibility", "private"))
            .put(new org.json.JSONObject().put("day", "2026-11-17").put("title", "회사 회의").put("category", "work"));
        WidgetEvents.Snapshot pSnap = WidgetEvents.parse(personalLeave.toString(), LocalDate.of(2026, 11, 17), false, true);
        assertTrue(WidgetEvents.hasPersonalLeave(pSnap.personalLeaveDays, LocalDate.of(2026, 11, 17)));
        assertTrue(pSnap.offLines.contains("정성대 휴가"));
        assertFalse(pSnap.offLines.contains("회사 회의"));
        // Clear widget_leave_days after test so other tests start clean.
        RuntimeEnvironment.getApplication().getSharedPreferences("famical", Context.MODE_PRIVATE).edit().remove("widget_leave_days").apply();
    }
    @Test public void crossMonthRangeIsClampedToDisplayedMonth() throws Exception {
        WidgetEvents.Snapshot snapshot=WidgetEvents.parse("[{\"day\":\"2026-10-30\",\"end_day\":\"2026-11-02\",\"title\":\"range\"}]",LocalDate.of(2026,11,17),false);
        java.util.List<java.util.List<Integer>> colors=WidgetEvents.monthColors(snapshot.monthEvents,java.time.YearMonth.of(2026,11),false);
        assertEquals(1,colors.get(1).size());assertEquals(1,colors.get(2).size());assertTrue(colors.get(3).isEmpty());
    }
    private int countColor(View view,int color) {
        Bitmap bitmap=Bitmap.createBitmap(view.getWidth(),view.getHeight(),Bitmap.Config.ARGB_8888);view.draw(new Canvas(bitmap));
        int count=0;for(int y=0;y<bitmap.getHeight();y++)for(int x=0;x<bitmap.getWidth();x++)if(bitmap.getPixel(x,y)==color)count++;
        bitmap.recycle();return count;
    }
    @Test public void renderPreviewAtPhoneAndFoldableSizes() throws Exception {
        String output=System.getProperty("famical.preview.dir",System.getProperty("java.io.tmpdir")+"/famical-widget-previews");
        new File(output).mkdirs();
        for(int[] size:new int[][]{{300,480},{480,400},{260,280}}) {
            View view=render(size[0],size[1],LocalDate.of(2026,11,17));
            Bitmap bitmap=Bitmap.createBitmap(view.getWidth(),view.getHeight(),Bitmap.Config.ARGB_8888);view.draw(new Canvas(bitmap));
            try(FileOutputStream file=new FileOutputStream(new File(output,"widget-"+size[0]+"x"+size[1]+".png"))) {bitmap.compress(Bitmap.CompressFormat.PNG,100,file);}
        }
    }
}
