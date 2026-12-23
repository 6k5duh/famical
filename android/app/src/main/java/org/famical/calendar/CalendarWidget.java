package org.famical.calendar;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.widget.RemoteViews;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.concurrent.Executors;

public class CalendarWidget extends AppWidgetProvider {
    static final String PREVIOUS="org.famical.calendar.WIDGET_PREVIOUS", NEXT="org.famical.calendar.WIDGET_NEXT";
    static final String REFRESH="org.famical.calendar.WIDGET_REFRESH";
    private static final java.util.concurrent.ExecutorService WORK=Executors.newSingleThreadExecutor();
    private static final Handler MAIN=new Handler(Looper.getMainLooper());
    @Override public void onUpdate(Context context,AppWidgetManager manager,int[] ids) { refresh(context,goAsync()); }
    @Override public void onAppWidgetOptionsChanged(Context context,AppWidgetManager manager,int id,android.os.Bundle options) {
        renderOne(context,manager,id,options,context.getSharedPreferences("famical",Context.MODE_PRIVATE).getString("widget_status","갱신해 주세요"));
    }
    @Override public void onReceive(Context context,Intent intent) {
        if (PREVIOUS.equals(intent.getAction()) || NEXT.equals(intent.getAction())) {
            int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            if (id == AppWidgetManager.INVALID_APPWIDGET_ID || manager.getAppWidgetInfo(id) == null) return;
            SharedPreferences prefs = context.getSharedPreferences("famical", Context.MODE_PRIVATE);
            YearMonth current = YearMonth.now();
            YearMonth target = displayedMonth(prefs, id, current).plusMonths(NEXT.equals(intent.getAction()) ? 1 : -1);
            if (target.getYear() < 1900 || target.getYear() > 2099) return;
            SharedPreferences.Editor edit = prefs.edit();
            if (target.equals(current)) edit.remove("widget_display_" + id);
            else edit.putString("widget_display_" + id, target.toString());
            edit.apply();
            renderOne(context, manager, id, manager.getAppWidgetOptions(id), "");
            return;
        }
        if(REFRESH.equals(intent.getAction())) refresh(context,goAsync());
        else super.onReceive(context,intent);
    }
    private static YearMonth displayedMonth(SharedPreferences prefs, int id, YearMonth current) {
        String saved = prefs.getString("widget_display_" + id, null);
        return saved == null ? current : YearMonth.parse(saved);
    }
    @Override public void onDeleted(Context context, int[] ids) {
        SharedPreferences.Editor edit = context.getSharedPreferences("famical", Context.MODE_PRIVATE).edit();
        for (int id : ids) edit.remove("widget_display_" + id);
        edit.apply();
    }
    public static void refreshAll(Context context) {
        Context app=context.getApplicationContext();
        int[] ids=AppWidgetManager.getInstance(app).getAppWidgetIds(new android.content.ComponentName(app,CalendarWidget.class));
        if(ids.length>0) refresh(app,null);
    }
    private static void refresh(Context original,android.content.BroadcastReceiver.PendingResult pending) {
        Context context=original.getApplicationContext();SharedPreferences p=context.getSharedPreferences("famical",Context.MODE_PRIVATE);
        scheduleBoundary(context,p);
        NativeStore nativeStore=NativeStore.get(context);
        if(nativeStore.view().optJSONObject("user")!=null) {
            WORK.execute(()->{try{nativeStore.updateWidget();nativeStore.sync();}finally{if(pending!=null)pending.finish();}});
            return;
        }
        String server=p.getString("server","");String cookie;
        try { cookie=server.isEmpty()?null:SessionCookies.get(context,server); }
        catch(RuntimeException e) { cookie=null; }
        String session=cookie==null?"":cookie;String fingerprint=hash(server+"\n"+session);
        boolean includePrivate=p.getBoolean("widget_private",false);
        boolean autoSwitch=p.getBoolean("widget_auto_switch",false);
        if(!fingerprint.equals(p.getString("widget_session",""))) p.edit().remove("widget_lines").remove("widget_lines_work").remove("widget_lines_off").remove("widget_leave_days").remove("widget_day").remove("widget_time").remove("widget_month_events").remove("widget_month").putString("widget_session",fingerprint).apply();
        render(context,"갱신 중");
        if(server.isEmpty() || session.isEmpty()) {
            clear(p);render(context,"앱에서 서버 설정·로그인해 주세요");if(pending!=null)pending.finish();return;
        }
        WORK.execute(()->{
            String status;String lines=null,workLines=null,offLines=null,leaveDays=null,monthEvents=null;LocalDate today=LocalDate.now();
            try {
                String origin=ServerAddress.normalize(server);
                CalendarApi accountApi=new CalendarApi(origin,session,()->origin.equals(p.getString("server",""))&&session.equals(SessionCookies.get(context,origin)));
                org.json.JSONObject account=accountApi.me().optJSONObject("user");
                if(account==null)throw new IllegalStateException("Login required");
                AccountPreferences.store(p,account);
                HttpURLConnection conn=(HttpURLConnection)new URL(origin+"api/events?month="+YearMonth.from(today)).openConnection();
                conn.setInstanceFollowRedirects(false);conn.setConnectTimeout(3000);conn.setReadTimeout(4000);
                conn.setRequestProperty("Cookie",session);conn.setRequestProperty("Accept","application/json");
                try {
                    int code=conn.getResponseCode();
                    if(code==401 || code==403) { status="앱에서 다시 로그인해 주세요";lines=""; }
                    else if(code!=200) { status="서버 응답 오류 · 앱에서 확인"; }
                    else {
                        java.io.ByteArrayOutputStream buffer=new java.io.ByteArrayOutputStream();
                        byte[] bytes=new byte[4096];int count;try(java.io.InputStream in=conn.getInputStream()){while((count=in.read(bytes))!=-1){buffer.write(bytes,0,count);if(buffer.size()>2_000_000)throw new java.io.IOException("Response too large");}}
                        String body=buffer.toString("UTF-8");
                        WidgetEvents.Snapshot snapshot=WidgetEvents.parse(body,today,includePrivate,autoSwitch);
                        lines=snapshot.todayLines;workLines=snapshot.workLines;offLines=snapshot.offLines;leaveDays=snapshot.personalLeaveDays;monthEvents=snapshot.monthEvents;
                        status=java.time.LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm"))+" 갱신";
                    }
                } finally { conn.disconnect(); }
            } catch(Exception e) { status="연결 실패 · 마지막 갱신 내용"; }
            String result=lines,resultWork=workLines,resultOff=offLines,resultLeave=leaveDays,markers=monthEvents,message=status;
            MAIN.post(()->{
                String current=p.getString("server","");String currentCookie;
                try { currentCookie=current.isEmpty()?"":SessionCookies.get(context,current); }catch(RuntimeException e){currentCookie="";}
                if(includePrivate==p.getBoolean("widget_private",false) && autoSwitch==p.getBoolean("widget_auto_switch",false) && fingerprint.equals(hash(current+"\n"+(currentCookie==null?"":currentCookie)))) {
                    if(result!=null) {
                        if(result.isEmpty()) clear(p);
                        else p.edit().putString("widget_lines",result).putString("widget_lines_work",resultWork==null?"":resultWork).putString("widget_lines_off",resultOff==null?"":resultOff).putString("widget_leave_days",resultLeave==null?"":resultLeave).putString("widget_day",today.toString()).putString("widget_time",message).putString("widget_month_events",markers==null?"[]":markers).putString("widget_month",YearMonth.from(today).toString()).apply();
                    }
                    render(context,message);
                }
                if(pending!=null)pending.finish();
            });
        });
    }
    /** Wake the widget at the next 00:35/07:10/15:55 switch boundary while auto-switch is on. */
    static void scheduleBoundary(Context context,SharedPreferences p) {
        AlarmManager alarms=(AlarmManager)context.getSystemService(Context.ALARM_SERVICE);
        if(alarms==null)return;
        Intent intent=new Intent(context,CalendarWidget.class).setAction(REFRESH);
        PendingIntent pending=PendingIntent.getBroadcast(context,1,intent,
                PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        if(!p.getBoolean("widget_auto_switch",false)) { alarms.cancel(pending); return; }
        long at=WidgetSummary.nextBoundary(LocalDateTime.now())
                .atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,pending);
    }
    private static void clear(SharedPreferences p) { p.edit().remove("widget_lines").remove("widget_lines_work").remove("widget_lines_off").remove("widget_leave_days").remove("widget_day").remove("widget_time").remove("widget_month_events").remove("widget_month").apply(); }
    private static String hash(String text) {
        try { byte[] bytes=MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));StringBuilder s=new StringBuilder();for(byte b:bytes)s.append(String.format(Locale.ROOT,"%02x",b));return s.toString(); }
        catch(java.security.NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
    static void renderCached(Context context) { render(context,"기기 저장 일정"); }
    private static void render(Context context,String status) {
        SharedPreferences p=context.getSharedPreferences("famical",Context.MODE_PRIVATE);
        p.edit().putString("widget_status",status).apply();
        AppWidgetManager manager=AppWidgetManager.getInstance(context);
        int[] ids=manager.getAppWidgetIds(new android.content.ComponentName(context,CalendarWidget.class));
        for(int id:ids) renderOne(context,manager,id,manager.getAppWidgetOptions(id),status);
    }
    private static void renderOne(Context context,AppWidgetManager manager,int id,android.os.Bundle options,String status) {
        LocalDate today = LocalDate.now();
        SharedPreferences prefs = context.getSharedPreferences("famical", Context.MODE_PRIVATE);
        YearMonth month = displayedMonth(prefs, id, YearMonth.from(today));
        String markers = "[]";
        if (month.toString().equals(prefs.getString("widget_month", ""))) {
            markers = prefs.getString("widget_month_events", "[]");
        } else {
            try {
                NativeStore store = NativeStore.get(context);
                if (store.view().optJSONObject("user") != null) markers = store.widgetSnapshot(month.atDay(1)).monthEvents;
            } catch (org.json.JSONException ignored) { }
        }
        RemoteViews views;
        if(android.os.Build.VERSION.SDK_INT>=31) {
            java.util.ArrayList<android.util.SizeF> sizes=options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);
            java.util.Map<android.util.SizeF,RemoteViews> variants=new java.util.LinkedHashMap<>();
            if(sizes!=null) for(android.util.SizeF size:sizes) {
                if(size.getWidth()>0 && size.getHeight()>0 && variants.size()<8)
                    variants.put(size,WidgetRenderer.create(context,size.getWidth(),size.getHeight(),today,month,id,markers));
            }
            views=variants.isEmpty()?fallbackView(context,options,today,month,id,markers):new RemoteViews(variants);
        } else views=fallbackView(context,options,today,month,id,markers);
        manager.updateAppWidget(id,views);
    }
    private static RemoteViews fallbackView(Context context,android.os.Bundle options,LocalDate today,YearMonth month,int id,String markers) {
        boolean landscape=context.getResources().getConfiguration().orientation==android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        int width=options.getInt(landscape?AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH:AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH,280);
        int height=options.getInt(landscape?AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT:AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT,320);
        return WidgetRenderer.create(context,width,height,today,month,id,markers);
    }
}
