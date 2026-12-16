package com.makeflow.daftara.cashier;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.speech.RecognizerIntent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;

/**
 * الكلام بدل الكتابة في «اسأل دفترة»: يفتح نافذة التعرّف على الكلام في أندرويد (خدمة Google) ويرجع النص.
 * لا يحتاج إذن الميكروفون: الخدمة نفسها تسجّل وتطلب الإذن لنفسها.
 */
@CapacitorPlugin(name = "Speech")
public class SpeechPlugin extends Plugin {
    private Intent intent(PluginCall call) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        String lang = call == null ? "ar" : call.getString("lang", "ar");
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        if (call != null) i.putExtra(RecognizerIntent.EXTRA_PROMPT, call.getString("prompt", "تكلّم الآن…"));
        return i;
    }

    @PluginMethod
    public void available(PluginCall call) {
        JSObject r = new JSObject();
        r.put("available", !getContext().getPackageManager().queryIntentActivities(intent(null), 0).isEmpty());
        call.resolve(r);
    }

    @PluginMethod
    public void listen(PluginCall call) {
        try {
            startActivityForResult(call, intent(call), "onResult");
        } catch (ActivityNotFoundException e) {
            call.reject("unavailable", "unavailable");
        }
    }

    @ActivityCallback
    private void onResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject r = new JSObject();
        String text = "";
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> m = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (m != null && !m.isEmpty() && m.get(0) != null) text = m.get(0);
        }
        r.put("text", text);
        call.resolve(r);
    }
}
