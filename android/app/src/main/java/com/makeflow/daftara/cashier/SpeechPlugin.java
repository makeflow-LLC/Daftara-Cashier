package com.makeflow.daftara.cashier;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * الكلام بدل الكتابة في «اسأل دفترة». طريقتان:
 * 1) start/stop/cancel: الاستماع داخل التطبيق نفسه (SpeechRecognizer) — الكلام يظهر مكتوبًا وأنت تتكلم،
 *    بلا نافذة فوق التطبيق. يحتاج إذن الميكروفون مرة واحدة.
 * 2) listen: نافذة التعرّف على الكلام في أندرويد (خدمة Google) — الطريقة الأولى، تبقى احتياطًا حين لا تعمل الثانية.
 * الأحداث: partial { text } أثناء الكلام، state { state: ready | speaking | processing }، level { value: 0..1 }.
 */
@CapacitorPlugin(name = "Speech", permissions = { @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO }) })
public class SpeechPlugin extends Plugin {
    private SpeechRecognizer recognizer;
    private PluginCall live;
    private long lastLevel = 0;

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
        boolean inApp = false;
        try { inApp = SpeechRecognizer.isRecognitionAvailable(getContext()); } catch (Exception ignored) { }
        r.put("live", inApp);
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

    // ---------- الاستماع داخل التطبيق ----------
    @PluginMethod
    public void start(PluginCall call) {
        boolean ok = false;
        try { ok = SpeechRecognizer.isRecognitionAvailable(getContext()); } catch (Exception ignored) { }
        if (!ok) { call.reject("unavailable", "unavailable"); return; }
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAlias("mic", call, "onMicPermission");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void onMicPermission(PluginCall call) {
        if (call == null) return;
        if (getPermissionState("mic") == PermissionState.GRANTED) begin(call);
        else call.reject("denied", "denied");
    }

    private void begin(final PluginCall call) {
        call.setKeepAlive(true);
        getActivity().runOnUiThread(() -> {
            try {
                release(true);
                live = call;
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                recognizer.setRecognitionListener(new Listener());
                Intent i = intent(call);
                i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
                i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
                recognizer.startListening(i);
            } catch (Exception e) {
                fail("unavailable");
            }
        });
    }

    /** أنهِ الاستماع الآن وأعطني ما سمعت. */
    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try { if (recognizer != null) recognizer.stopListening(); } catch (Exception ignored) { }
            call.resolve();
        });
    }

    /** ألغِ الاستماع: النتيجة نص فارغ. */
    @PluginMethod
    public void cancel(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            finish("", null);
            call.resolve();
        });
    }

    private void release(boolean cancelPending) {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) { }
            try { recognizer.destroy(); } catch (Exception ignored) { }
            recognizer = null;
        }
        if (cancelPending && live != null) {
            JSObject r = new JSObject();
            r.put("text", "");
            live.resolve(r);
            live.release(bridge);
            live = null;
        }
    }

    private void finish(String text, ArrayList<String> all) {
        PluginCall call = live;
        live = null;
        release(false);
        if (call == null) return;
        JSObject r = new JSObject();
        r.put("text", text == null ? "" : text);
        JSArray alts = new JSArray();
        if (all != null) for (String s : all) if (s != null) alts.put(s);
        r.put("alternatives", alts);
        call.resolve(r);
        call.release(bridge);
    }

    private void fail(String code) {
        PluginCall call = live;
        live = null;
        release(false);
        if (call == null) return;
        call.reject(code, code);
        call.release(bridge);
    }

    private void state(String s) {
        JSObject r = new JSObject();
        r.put("state", s);
        notifyListeners("state", r);
    }

    private static String first(Bundle b) {
        ArrayList<String> m = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return m != null && !m.isEmpty() && m.get(0) != null ? m.get(0) : "";
    }

    private class Listener implements RecognitionListener {
        @Override public void onReadyForSpeech(Bundle params) { state("ready"); }
        @Override public void onBeginningOfSpeech() { state("speaking"); }
        @Override public void onEndOfSpeech() { state("processing"); }
        @Override public void onBufferReceived(byte[] buffer) { }
        @Override public void onEvent(int eventType, Bundle params) { }

        @Override public void onRmsChanged(float rmsdB) {
            long now = System.currentTimeMillis();
            if (now - lastLevel < 120) return;
            lastLevel = now;
            JSObject r = new JSObject();
            r.put("value", Math.max(0, Math.min(1, (rmsdB + 2) / 12)));
            notifyListeners("level", r);
        }

        @Override public void onPartialResults(Bundle partial) {
            String t = first(partial);
            if (t.isEmpty()) return;
            JSObject r = new JSObject();
            r.put("text", t);
            notifyListeners("partial", r);
        }

        @Override public void onResults(Bundle results) {
            finish(first(results), results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION));
        }

        @Override public void onError(int error) {
            // لم يُسمع كلام: ليس خطأ
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) { finish("", null); return; }
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) { fail("denied"); return; }
            if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) { fail("network"); return; }
            // 12 / 13: اللغة غير مدعومة أو غير منزّلة على هذا الجهاز
            if (error == 12 || error == 13) { fail("lang"); return; }
            fail("error");
        }
    }

    @Override
    protected void handleOnDestroy() {
        release(true);
        super.handleOnDestroy();
    }
}
