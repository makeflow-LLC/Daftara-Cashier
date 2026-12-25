package com.makeflow.daftara.cashier;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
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
import androidx.core.content.ContextCompat;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * طابعات الكاشير (فواتير ESC/POS، ملصقات) ودرج النقد الموصول بها: بلوتوث، سلك USB، أو الشبكة. الصفحة ترسم الفاتورة صورةً
 * (فالعربية سليمة على أي طابعة) وتحوّلها إلى أوامر طباعة، وهذه الإضافة ترسلها فقط.
 * بلوتوث: نستعمل الطابعات المقترنة في إعدادات بلوتوث بالجوال فقط: لا بحث عن أجهزة، فلا إذن موقع.
 *  - list(): الأجهزة المقترنة → {devices: [{name, address, major}]}
 *  - print({address, data (base64), rate, lead}): يتصل ويرسل بسرعة الطباعة ثم ينتظر حتى تُطبع ويغلق
 *  - usbList() / usbPrint({vendorId, productId, data}): طابعة على سلك USB (أندرويد يسأل عن الإذن أول مرة)
 *  - netPrint({host, port, data}) / netScan(): طابعة على شبكة المحل (المنفذ 9100)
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

    // ---------- سلك USB ----------
    private static final String USB_PERMISSION = "com.makeflow.daftara.cashier.USB_PERMISSION";

    /** واجهة الطابعة (الفئة 7) ومخرج الإرسال فيها، أو null إن لم يكن الجهاز طابعة. */
    private static UsbInterface printerOf(UsbDevice d) {
        for (int i = 0; i < d.getInterfaceCount(); i++) {
            if (d.getInterface(i).getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER && outOf(d.getInterface(i)) != null) return d.getInterface(i);
        }
        return null;
    }

    private static UsbEndpoint outOf(UsbInterface f) {
        for (int i = 0; i < f.getEndpointCount(); i++) {
            UsbEndpoint e = f.getEndpoint(i);
            if (e.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && e.getDirection() == UsbConstants.USB_DIR_OUT) return e;
        }
        return null;
    }

    private UsbManager usb() {
        return (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
    }

    @PluginMethod
    public void usbList(PluginCall call) {
        JSArray arr = new JSArray();
        UsbManager m = usb();
        if (m != null) for (UsbDevice d : m.getDeviceList().values()) {
            if (printerOf(d) == null) continue;
            String name = ((d.getManufacturerName() != null ? d.getManufacturerName() + " " : "") + (d.getProductName() != null ? d.getProductName() : "")).trim();
            JSObject o = new JSObject();
            o.put("name", name.isEmpty() ? "USB " + d.getVendorId() + ":" + d.getProductId() : name);
            o.put("vendorId", d.getVendorId());
            o.put("productId", d.getProductId());
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("devices", arr);
        call.resolve(r);
    }

    @PluginMethod
    public void usbPrint(PluginCall call) {
        final UsbManager m = usb();
        final int vendor = call.getInt("vendorId", -1);
        final int product = call.getInt("productId", -1);
        final String data = call.getString("data");
        if (data == null) { call.reject("bad input"); return; }
        UsbDevice hit = null;
        if (m != null) for (UsbDevice d : m.getDeviceList().values()) if (d.getVendorId() == vendor && d.getProductId() == product && printerOf(d) != null) hit = d;
        if (hit == null) { call.reject("no usb printer", "NO_USB"); return; }
        final UsbDevice device = hit;
        final byte[] bytes = Base64.decode(data, Base64.DEFAULT);
        if (m.hasPermission(device)) { usbSend(m, device, bytes, call); return; }
        BroadcastReceiver answer = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                c.unregisterReceiver(this);
                if (m.hasPermission(device)) usbSend(m, device, bytes, call);
                else call.reject("usb permission denied", "PERMISSION");
            }
        };
        ContextCompat.registerReceiver(getContext(), answer, new IntentFilter(USB_PERMISSION), ContextCompat.RECEIVER_NOT_EXPORTED);
        // النظام يضيف نتيجة السؤال إلى الـ Intent، فيجب أن يقبل التعديل (ومحدّد بحزمتنا)
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        m.requestPermission(device, PendingIntent.getBroadcast(getContext(), 0, new Intent(USB_PERMISSION).setPackage(getContext().getPackageName()), flags));
    }

    private void usbSend(UsbManager m, UsbDevice device, byte[] bytes, PluginCall call) {
        new Thread(() -> {
            UsbInterface f = printerOf(device);
            UsbDeviceConnection c = m.openDevice(device);
            if (c == null || f == null) { call.reject("cannot open usb", "PRINT_FAILED"); return; }
            try {
                if (!c.claimInterface(f, true)) throw new IOException("cannot claim usb");
                UsbEndpoint out = outOf(f);
                for (int i = 0; i < bytes.length; ) {
                    // الطابعة تؤخر الاستلام حتى تفرغ ذاكرتها: مهلة طويلة لكل جزء
                    int n = c.bulkTransfer(out, bytes, i, Math.min(4096, bytes.length - i), 10000);
                    if (n <= 0) throw new IOException("usb transfer failed");
                    i += n;
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "print failed", "PRINT_FAILED");
            } finally {
                c.releaseInterface(f);
                c.close();
            }
        }).start();
    }

    // ---------- الشبكة ----------
    @PluginMethod
    public void netPrint(PluginCall call) {
        final String host = call.getString("host", "");
        final int port = call.getInt("port", 9100);
        final String data = call.getString("data");
        if (data == null || !host.matches("(\\d{1,3}\\.){3}\\d{1,3}")) { call.reject("bad input"); return; }
        new Thread(() -> {
            try (Socket s = new Socket()) {
                InetAddress a = InetAddress.getByName(host); // عنوان رقمي: لا سؤال DNS
                if (!a.isSiteLocalAddress() && !a.isLoopbackAddress() && !a.isLinkLocalAddress()) { call.reject("not local", "NOT_LOCAL"); return; }
                s.connect(new InetSocketAddress(a, port), 5000);
                s.setSoTimeout(3000);
                OutputStream out = s.getOutputStream();
                out.write(Base64.decode(data, Base64.DEFAULT));
                out.flush();
                s.shutdownOutput();
                // ننتظر أن تغلق الطابعة (استلمت كل شيء)، وإلا فثلاث ثوانٍ
                try { while (s.getInputStream().read() >= 0) { } } catch (IOException ignored) { }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "print failed", "PRINT_FAILED");
            }
        }).start();
    }

    /** عناوين هذا الجهاز على شبكاته المحلية (واي فاي أو نقطة اتصال): {ips: [...]} — لوصل جهازين بلا إنترنت. */
    @PluginMethod
    public void netIps(PluginCall call) {
        List<String> own = new ArrayList<>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InetAddress a : Collections.list(n.getInetAddresses())) if (a instanceof Inet4Address && a.isSiteLocalAddress()) own.add(a.getHostAddress());
            }
        } catch (Exception ignored) { }
        JSObject r = new JSObject();
        r.put("ips", new JSArray(own));
        call.resolve(r);
    }

    /** الأجهزة التي تفتح المنفذ 9100 (طابعات) على شبكة هذا الجهاز: {hosts: [...]} */
    @PluginMethod
    public void netScan(PluginCall call) {
        new Thread(() -> {
            List<String> found = Collections.synchronizedList(new ArrayList<>());
            ExecutorService pool = Executors.newFixedThreadPool(48);
            try {
                for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    for (InetAddress a : Collections.list(n.getInetAddresses())) {
                        if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                        String own = a.getHostAddress();
                        String net = own.substring(0, own.lastIndexOf('.') + 1);
                        for (int i = 1; i < 255; i++) {
                            final String host = net + i;
                            if (host.equals(own)) continue;
                            pool.execute(() -> {
                                try (Socket s = new Socket()) { s.connect(new InetSocketAddress(host, 9100), 700); found.add(host); } catch (IOException ignored) { }
                            });
                        }
                    }
                }
                pool.shutdown();
                pool.awaitTermination(20, TimeUnit.SECONDS);
            } catch (Exception ignored) {
            } finally { pool.shutdownNow(); }
            List<String> hosts = new ArrayList<>(found);
            Collections.sort(hosts);
            JSObject r = new JSObject();
            r.put("hosts", new JSArray(hosts));
            call.resolve(r);
        }).start();
    }
}
