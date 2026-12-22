package com.makeflow.daftara.cashier;

import android.annotation.SuppressLint;
import android.app.Presentation;
import android.content.Context;
import android.hardware.display.DisplayManager;
import android.os.Bundle;
import android.view.Display;
import android.view.WindowManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/**
 * شاشة الزبون على أجهزة الكاشير أندرويد ذات الشاشتين: صفحة display.html من ملفات التطبيق على الشاشة الثانية.
 * بدونها ينسخ أندرويد شاشة البائع عليها، فيرى الزبون ما لا يخصه.
 *  - info() → {count}   - show() → {shown}   - update({state: json})   - hide()
 * تُعرض من جديد وحدها إن فُصلت الشاشة ووُصلت أو رجع التطبيق من الخلفية.
 */
@CapacitorPlugin(name = "CustomerDisplay")
public class CustomerDisplayPlugin extends Plugin implements DisplayManager.DisplayListener {
    private Screen screen;
    private boolean wanted = false;
    private String state = null;

    private DisplayManager manager() {
        return (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
    }

    private Display second() {
        Display[] d = manager().getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION);
        return d.length > 0 ? d[0] : null;
    }

    @Override
    public void load() {
        manager().registerDisplayListener(this, null);
    }

    /** على خيط الواجهة: يعرض أو يخفي حسب المطلوب والموجود. */
    private boolean apply() {
        Display d = wanted ? second() : null;
        if (screen != null && (d == null || screen.getDisplay().getDisplayId() != d.getDisplayId() || !screen.isShowing())) { screen.dismiss(); screen = null; }
        if (d == null) return false;
        if (screen == null) {
            try {
                screen = new Screen(getActivity(), d);
                screen.show();
            } catch (WindowManager.InvalidDisplayException e) { screen = null; return false; }
        }
        return true;
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("count", second() != null ? 2 : 1);
        call.resolve(r);
    }

    @PluginMethod
    public void show(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            wanted = true;
            JSObject r = new JSObject();
            r.put("shown", apply());
            call.resolve(r);
        });
    }

    @PluginMethod
    public void update(PluginCall call) {
        final String s = call.getString("state");
        getActivity().runOnUiThread(() -> {
            state = s;
            if (screen != null) screen.push();
            call.resolve();
        });
    }

    @PluginMethod
    public void hide(PluginCall call) {
        getActivity().runOnUiThread(() -> { wanted = false; apply(); call.resolve(); });
    }

    @Override
    protected void handleOnResume() { if (wanted) apply(); }

    @Override
    protected void handleOnDestroy() {
        manager().unregisterDisplayListener(this);
        wanted = false;
        if (screen != null) screen.dismiss();
        screen = null;
    }

    private void again() { if (getActivity() != null) getActivity().runOnUiThread(() -> { if (wanted) apply(); }); }

    @Override
    public void onDisplayAdded(int id) { again(); }

    @Override
    public void onDisplayRemoved(int id) { again(); }

    @Override
    public void onDisplayChanged(int id) { }

    private class Screen extends Presentation {
        private WebView web;
        private boolean ready = false;

        Screen(Context c, Display d) { super(c, d); }

        @SuppressLint("SetJavaScriptEnabled")
        @Override
        protected void onCreate(Bundle b) {
            super.onCreate(b);
            web = new WebView(getContext());
            web.getSettings().setJavaScriptEnabled(true);
            web.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView v, String url) { ready = true; push(); }
            });
            setContentView(web);
            web.loadUrl("file:///android_asset/public/display.html");
        }

        /** الحالة تصل نصًّا داخل JSON.quote: لا يُنفَّذ منها شيء. */
        void push() {
            if (ready && state != null) web.evaluateJavascript("cashierDisplay(" + JSONObject.quote(state) + ")", null);
        }

        @Override
        protected void onStop() {
            super.onStop();
            if (web != null) web.destroy();
            web = null;
            ready = false;
        }
    }
}
