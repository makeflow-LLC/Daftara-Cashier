package com.makeflow.daftara.cashier;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.Build;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

/**
 * طابعة الفواتير الحرارية عبر بلوتوث (58 أو 80 ملم، أوامر ESC/POS). الصفحة ترسم الفاتورة صورةً
 * (فالعربية سليمة على أي طابعة) وتحوّلها إلى أوامر طباعة، وهذه الإضافة ترسلها فقط.
 * نستعمل الطابعات المقترنة في إعدادات بلوتوث بالجوال فقط: لا بحث عن أجهزة، فلا إذن موقع.
 *  - list(): الأجهزة المقترنة → {devices: [{name, address, major}]}
 *  - print({address, data (base64), rate, lead}): يتصل ويرسل بسرعة الطباعة ثم ينتظر حتى تُطبع ويغلق
 *
 * لماذا السرعة؟ write() على مقبس بلوتوث يرجع حين تدخل البايتات ذاكرة الجوال، لا حين تصل الطابعة. كنا نرسل
 * كل الفاتورة دفعة واحدة ثم نغلق بعد 0.4 ثانية، فيُرمى ما لم يصل بعد وتخرج الفاتورة مقطوعة (نحو 12 صنفًا
 * على ورق 58). الآن لا نسبق الطابعة بأكثر من lead بايت (ذاكرتها)، ولا نغلق حتى يكون كل شيء قد طُبع.
 */
@CapacitorPlugin(name = "ThermalPrinter", permissions = { @Permission(alias = "bt", strings = { Manifest.permission.BLUETOOTH_CONNECT }) })
public class ThermalPrinterPlugin extends Plugin {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    /** بايت/ثانية تطبعها طابعة 58 ملم بطيئة (48 بايت للسطر × 400 سطر/ث = 50 ملم/ث) إن لم تُرسل الصفحة rate. */
    private static final int DEFAULT_RATE = 19200;
    private static final int DEFAULT_LEAD = 4096;

    /** قبل أندرويد 12 إذن بلوتوث يُعطى عند التثبيت. */
    private boolean granted() {
        return Build.VERSION.SDK_INT < 31 || getPermissionState("bt") == PermissionState.GRANTED;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return m != null ? m.getAdapter() : null;
    }

    @PluginMethod
    public void list(PluginCall call) {
        if (!granted()) { requestPermissionForAlias("bt", call, "afterPermission"); return; }
        doList(call);
    }

    @PluginMethod
    public void print(PluginCall call) {
        if (!granted()) { requestPermissionForAlias("bt", call, "afterPermission"); return; }
        doPrint(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (!granted()) { call.reject("no permission", "PERMISSION"); return; }
        if ("print".equals(call.getMethodName())) doPrint(call);
        else doList(call);
    }

    @SuppressLint("MissingPermission")
    private void doList(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) { call.reject("no bluetooth", "NO_BT"); return; }
        if (!a.isEnabled()) { call.reject("bluetooth off", "BT_OFF"); return; }
        JSArray arr = new JSArray();
        for (BluetoothDevice d : a.getBondedDevices()) {
            JSObject o = new JSObject();
            o.put("name", d.getName() != null ? d.getName() : d.getAddress());
            o.put("address", d.getAddress());
            BluetoothClass c = d.getBluetoothClass();
            o.put("major", c != null ? c.getMajorDeviceClass() : -1);
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("devices", arr);
        call.resolve(r);
    }

    @SuppressLint("MissingPermission")
    private void doPrint(PluginCall call) {
        final String address = call.getString("address");
        final String data = call.getString("data");
        if (address == null || data == null || !BluetoothAdapter.checkBluetoothAddress(address)) { call.reject("bad input"); return; }
        final BluetoothAdapter a = adapter();
        if (a == null) { call.reject("no bluetooth", "NO_BT"); return; }
        if (!a.isEnabled()) { call.reject("bluetooth off", "BT_OFF"); return; }
        final byte[] bytes = Base64.decode(data, Base64.DEFAULT);
        final int rate = Math.max(2048, call.getInt("rate", DEFAULT_RATE));
        final int lead = Math.max(512, call.getInt("lead", DEFAULT_LEAD));
        // الاتصال يحجب حتى ثوانٍ: خارج خيط الواجهة
        new Thread(() -> {
            BluetoothSocket s = null;
            try {
                BluetoothDevice d = a.getRemoteDevice(address);
                s = d.createRfcommSocketToServiceRecord(SPP);
                try {
                    s.connect();
                } catch (IOException first) {
                    // بعض الطابعات الرخيصة تقبل الاتصال غير الآمن فقط
                    try { s.close(); } catch (IOException ignored) { }
                    s = d.createInsecureRfcommSocketToServiceRecord(SPP);
                    s.connect();
                }
                OutputStream out = s.getOutputStream();
                // أجزاء صغيرة بسرعة الطباعة: لا نسبق الطابعة بأكثر من lead بايت، فلا تمتلئ ذاكرتها ولا ذاكرة الجوال
                final long start = System.currentTimeMillis();
                for (int i = 0; i < bytes.length; i += 512) {
                    long ahead = (long) i - lead - (System.currentTimeMillis() - start) * rate / 1000;
                    if (ahead > 0) Thread.sleep(ahead * 1000 / rate);
                    out.write(bytes, i, Math.min(512, bytes.length - i));
                    out.flush();
                }
                // ننتظر حتى تخرج كل البايتات وتُطبع قبل الإغلاق (الإغلاق يرمي ما بقي في ذاكرة الجوال)
                long printedBy = start + (long) bytes.length * 1000 / rate;
                Thread.sleep(Math.max(0, printedBy - System.currentTimeMillis()) + 800);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "print failed", "PRINT_FAILED");
            } finally {
                if (s != null) try { s.close(); } catch (IOException ignored) { }
            }
        }).start();
    }
}
