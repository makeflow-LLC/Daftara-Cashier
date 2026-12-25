#!/usr/bin/env bash
# اختبار دخان على محاكي أندرويد (من .github/workflows/android.yml):
# يثبّت الـ APK، يقيس زمن الفتح، يمر بالإعداد الأول، ويفتح شاشة البيع من الزر العائم.
set -euo pipefail
PKG=com.makeflow.daftara.cashier
on_exit() {
  adb exec-out screencap -p > screenshot.png || true
  echo "--- on screen:"; grep -o 'text="[^"]*"' ui.xml 2>/dev/null | sort -u | head -40 || true
  echo "--- tab bar and screen edges:"; grep -oE '<node [^>]*(text|content-desc)="المزيد"[^>]*>' ui.xml 2>/dev/null | grep -oE 'bounds="[^"]*"' || true
  echo "--- why the app left the screen (crashes, kills, focus):"; { adb logcat -b crash -d | tail -n 60; adb logcat -b events -d | grep -E "am_crash|am_proc_died|am_kill|am_low_memory|wm_finish_activity|wm_task_to_front|wm_pause_activity" | tail -n 30; adb logcat -d | grep -E "Fatal signal|has died|Force finishing|lowmemorykiller|Render process|GraphicBuffer|ANR in" | tail -n 30; } 2>/dev/null || true
  echo "--- logcat:"; adb logcat -d | grep -iE "Capacitor|chromium|FATAL|AndroidRuntime" | tail -n 60 || true
}
trap on_exit EXIT

dump() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  adb shell cat /sdcard/ui.xml > ui.xml 2>/dev/null || true
}

# يضغط على أول عنصر نصّه (أو وصفه) يحتوي $1، كما يراه UiAutomator داخل الـ WebView
tap() {
  local covered= scrolled=
  # 25: «المزيد» صفحة طويلة، و«الإعدادات» في آخرها تحتاج أكثر من عشر تمريرات
  for try in $(seq 1 25); do
    dump
    xy=$(python3 - "$1" "$scrolled" <<'PY'
import re, sys
xml = open('ui.xml', encoding='utf-8', errors='ignore').read()
want = sys.argv[1]
exact, partial = [], []
tabs = ('الرئيسية', 'الأصناف', 'بيع جديد', 'الديون', 'المزيد')
bar = None
for node in re.findall(r'<node [^>]*>', xml):
    t = re.search(r' text="([^"]*)"', node); d = re.search(r'content-desc="([^"]*)"', node)
    labels = ((t.group(1) if t else ''), (d.group(1) if d else ''))
    b = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node)
    if not b: continue
    x1, y1, x2, y2 = map(int, b.groups())
    if x2 <= x1 or y2 <= y1: continue
    hit = ((x1 + x2) // 2, (y1 + y2) // 2)
    # أعلى الشريط من أعلى زر فيه (لا من الكلمة داخل الزر، وهي أخفض منه): الشريط أعلى من أزراره بقليل
    if 'المزيد' in labels and y1 > 1700: bar = min(bar or y1, y1 - 20)
    if want in labels: exact.append(hit)
    elif any(want in l for l in labels): partial.append(hit)
# بعد تمرير الصفحة لا يعود الشريط الثابت في مكانه في شجرة WebView القديم، فلا نعرف أعلاه منها: نعدّ أسفل الشاشة كله تحته
if sys.argv[2]: bar = min(bar or 1900, 1900)
for x, y in exact[:1] or partial[:1]:
    print(x, y, 'covered' if bar and y >= bar and want not in tabs else '')
PY
)
    # تحت الشريط السفلي: الضغطة تقع على الشريط. نمرّر الصفحة، وإن بقي مكانه فهو فوق الشريط (نافذة) ونضغطه
    case "$xy" in *covered) if [ "$xy" != "$covered" ]; then covered=$xy; adb shell input swipe 540 1400 540 1000 300; sleep 2; continue; fi;; esac
    if [ -n "$xy" ]; then echo "tap '$1' at $xy"; adb shell input tap ${xy% *}; return 0; fi
    sleep 2
    # لم يظهر بعد بضع محاولات: لعله أسفل الشاشة، نمرّر قليلًا
    # ثم ننتظر توقف التمرير: موضع العنصر أثناء الحركة قديم فتقع الضغطة على غيره
    [ "$try" -ge 4 ] && { adb shell input swipe 540 1400 540 900 300; scrolled=1; sleep 2; }
  done
  echo "::error::'$1' not found on screen"; return 1
}

# يضغط أول حقل كتابة (EditText) على الشاشة — حقول WebView قد لا تظهر بنصها في UiAutomator
tap_edit() {
  for _ in $(seq 1 10); do
    dump
    xy=$(python3 - <<'PY'
import re
xml = open('ui.xml', encoding='utf-8', errors='ignore').read()
for node in re.findall(r'<node [^>]*>', xml):
    if 'class="android.widget.EditText"' not in node: continue
    b = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node)
    if not b: continue
    x1, y1, x2, y2 = map(int, b.groups())
    if x2 > x1 and y2 > y1:
        print((x1 + x2) // 2, (y1 + y2) // 2); break
PY
)
    if [ -n "$xy" ]; then echo "tap edit at $xy"; adb shell input tap $xy; return 0; fi
    sleep 2
  done
  echo "::error::no text field on screen"; return 1
}

expect() {
  for _ in $(seq 1 10); do dump; grep -q "$1" ui.xml && { echo "OK: $1"; return 0; }; sleep 2; done
  echo "::error::'$1' not on screen"; return 1
}

# كـ expect لما قد يكون أسفل الشاشة: شجرة الواجهة لا تذكر إلا الظاهر، فنمرّر قليلًا حتى يظهر
expect_down() {
  for _ in $(seq 1 10); do dump; grep -q "$1" ui.xml && { echo "OK: $1"; return 0; }; adb shell input swipe 540 1400 540 1000 300; sleep 2; done
  echo "::error::'$1' not on screen"; return 1
}

hide_kb() {
  sleep 1
  if adb shell dumpsys input_method | grep -q 'mInputShown=true'; then adb shell input keyevent 4; sleep 1; fi
}

adb install -r daftara-cashier.apk
# بلا إنترنت: الـ APK فيه عنوان الخادم الحقيقي، والاختبار يجب ألّا يكتب بيانات تجريبية فيه
# (ولا في الكتالوج المشترك). وهكذا نختبر أيضًا أن كل شيء يعمل بلا إنترنت.
adb shell svc wifi disable || true
adb shell svc data disable || true
adb shell cmd connectivity airplane-mode enable || adb shell settings put global airplane_mode_on 1 || true
# الكاميرا تُطلب عند فتح شاشة البيع؛ نمنحها مسبقًا حتى لا تقف نافذة الإذن أمام الاختبار
adb shell pm grant $PKG android.permission.CAMERA || true
echo "--- cold start:"
adb shell am start -W -n $PKG/.MainActivity | tee start.txt
echo "COLD_START_MS=$(grep -o 'TotalTime: [0-9]*' start.txt | grep -o '[0-9]*')"
sleep 6

# 1) الإعداد الأول: اسم المحل ثم النوع (المحاكي قد يتأخر في أول تشغيل للـ WebView: ننتظر حتى دقيقة)
expect 'أهلًا بك في دفترة كاشير' || { sleep 20; expect 'أهلًا بك في دفترة كاشير'; }
tap 'اسم المحل' || true
adb shell input text 'Shop1'
hide_kb
tap 'التالي'
expect 'ما نوع محلك'
tap 'بقالة'
# جرّب قبل أن تسجّل: المحل الجديد يدخل الرئيسية مباشرة بلا طلب حساب

# 2) الرئيسية
expect 'مبيعات اليوم'
expect 'Shop1'

# 3) شاشة البيع من الزر العائم
tap 'بيع جديد'
expect 'السلة فارغة'
adb shell input keyevent 4
expect 'مبيعات اليوم'

# 4) إضافة سريعة بالمسح (بالكتابة اليدوية: المحاكي بلا باركود حقيقي أمام الكاميرا)
tap 'الأصناف'
expect 'لا أصناف بعد'
tap 'أضف بالمسح'
expect 'إضافة سريعة'
sleep 3
tap_edit
adb shell input text '6291003000017'
hide_kb
tap 'تم'
expect 'حفظ وامسح التالي'
sleep 3   # الخانة تأخذ التركيز بعد فتح النافذة؛ الكتابة قبلها تذهب لغيرها
adb shell input text 'Milk'
adb shell input keyevent 61
adb shell input text '25'
adb shell input keyevent 66
sleep 2
expect 'Milk'
tap 'إغلاق'
expect 'صنف'
dump; grep -q 'Milk' ui.xml && echo "OK: product listed" || { echo "::error::product not in list"; exit 1; }
adb shell input keyevent 4
sleep 2

# 5) بيع: الباركود في البحث، ثم الدفع نقدًا
tap 'بيع جديد'
expect 'السلة فارغة'
sleep 2
tap_edit
adb shell input text '6291003000017'
adb shell input keyevent 66
hide_kb
expect 'Milk'
tap 'ادفع'
expect 'المطلوب'
tap 'نقدًا'
expect 'فاتورة بيع'
expect 'A-0001'
tap 'بيع جديد'
adb shell input keyevent 4
sleep 2
tap 'الرئيسية'
expect 'مبيعات اليوم'
dump; grep -q '25.00' ui.xml && echo "OK: home shows today's sales" || { echo "::error::home sales not updated"; exit 1; }

# 6) الديون ← الزبائن: زبون جديد ودين عليه
tap 'الديون'
expect 'لا زبائن بعد'
tap 'زبون جديد'
sleep 2
adb shell input text 'Ali'
adb shell input keyevent 66
expect 'دين جديد'
tap 'دين جديد'
sleep 2
adb shell input text '20'
adb shell input keyevent 66
sleep 2
expect 'كشف الحساب'
dump; grep -q '20.00' ui.xml && echo "OK: debt recorded" || { echo "::error::debt not shown"; exit 1; }
adb shell input keyevent 4
sleep 2
tap 'الرئيسية'
expect_down 'لك عند الزبائن'

# 6ب) ديون التجار: من بطاقة الرئيسية ← أول تاجر ← دين جديد عليه ← يظهر في كشفه
tap 'عليك للتجار'
expect 'سجّل ما عليك للتجار'
tap 'أضف أول تاجر'
sleep 2
adb shell input text 'Omar'
adb shell input keyevent 66
expect 'دفعت له'
tap 'دين جديد'
sleep 2
adb shell input text '30'
adb shell input keyevent 66
sleep 2
expect 'كشف الحساب'
dump; grep -q '30.00' ui.xml && echo "OK: trader debt recorded" || { echo "::error::trader debt not shown"; exit 1; }
expect 'حدّد موعد الدفع'
adb shell input keyevent 4
sleep 2
tap 'الرئيسية'
expect_down 'عليك للتجار'

# 7) المخزون: الصفحة تفتح على «كل الأصناف» (من أضاف بضاعة يجدها)، ثم التنبيهات (Milk بيع منه 1 بلا رصيد ← نفد)
adb shell input swipe 540 900 540 1800 300 # الاختصارات فوق بطاقات الديون
sleep 2
tap 'المخزون'
expect 'كل الأصناف'
expect 'Milk'
tap 'نفد'
expect 'اطلب من التاجر'
adb shell input keyevent 4
sleep 2

# 8) إغلاق الصندوق: بيع نقدي 25.00 ← المتوقع 25.00 ← نعدّ 25 ← مطابق
tap 'في الدرج'
expect 'يجب أن يكون في الدرج الآن'
tap 'أغلق الصندوق'
sleep 2
adb shell input text '25'
adb shell input keyevent 66
expect 'الصندوق مطابق'
tap 'تم'
adb shell input keyevent 4
sleep 2

# 9) التقارير تفتح من بطاقة الرئيسية
tap 'مبيعات اليوم'
expect 'صافي المبيعات'
expect 'Excel'
adb shell input keyevent 4
sleep 2

# 9ب) أجهزة الكاشير: شاشة ثانية وهمية، وطابعة شبكة هي مستمع داخل المحاكي نفسه على المنفذ 9100 (بلا إنترنت ولا adb بينهما)
adb shell settings put global overlay_display_devices 1024x600/160
PRINTED=/data/local/tmp/printed.bin
adb shell "rm -f $PRINTED; nohup nc -4 -p 9100 -L sh -c 'cat >> $PRINTED' >/data/local/tmp/nc.log 2>&1 &" </dev/null
sleep 1
adb shell "echo probe | nc -w 2 127.0.0.1 9100" </dev/null || true
sleep 1
adb shell "cat $PRINTED" | grep -q probe && echo "OK: test printer is listening" || { echo "::error::the test printer did not start: $(adb shell cat /data/local/tmp/nc.log)"; exit 1; }
adb shell "rm -f $PRINTED"
# ينتظر وصول $1 بايت على الأقل إلى الطابعة ثم ينسخها إلى printed.bin
printed() {
  for _ in $(seq 1 15); do n=$(adb shell "stat -c %s $PRINTED 2>/dev/null || echo 0" | tr -d '\r'); [ "${n:-0}" -ge "$1" ] && break; sleep 1; done
  sleep 1
  rm -f printed.bin; adb exec-out "cat $PRINTED 2>/dev/null" > printed.bin || true
  adb shell "rm -f $PRINTED"
  dump; echo "printer got $(stat -c %s printed.bin) bytes; app says: $(grep -oE 'text="(أُرسل أمر|لم نصل|اختر الطابعة)[^"]*"' ui.xml | head -1)"
}
tap 'المزيد'
tap 'الإعدادات'
tap 'أجهزة الكاشير'
expect 'طابعة الملصقات'
tap 'شاشة الزبون'
expect 'شغّل شاشة الزبون'
tap 'شغّل شاشة الزبون'
expect 'شاشة الزبون تعمل'
sleep 3
adb shell dumpsys window windows | grep -E "Window #|ty=" | grep -A1 "$PKG" || true
adb shell dumpsys window windows | grep -q 'ty=.*PRESENTATION' && echo "OK: customer display is on the second screen" || { echo "::error::no presentation window"; exit 1; }
D2=$(adb shell dumpsys SurfaceFlinger --display-id 2>/dev/null | grep -oE 'Display [0-9]+' | sed -n 2p | grep -oE '[0-9]+' || true)
[ -n "$D2" ] && adb exec-out screencap -p -d "$D2" > customer-display.png || true
adb shell input keyevent 4
expect 'طابعة الملصقات'
tap 'طابعة الفواتير'
tap 'شبكة (LAN / Wi-Fi)'
expect 'استعمل هذا العنوان'
tap_edit
adb shell input text '127.0.0.1'
hide_kb
tap 'استعمل هذا العنوان'
expect 'الطابعة: 127.0.0.1'
tap 'اطبع ورقة تجربة'
printed 1000
python3 - <<'PY'
b = open('printed.bin', 'rb').read()
assert b[:6] == b'\x1b@\x1dv0\x00' and b.endswith(b'\x1dVB\x00'), (len(b), b[:12])
print('OK: network printer received a full page,', len(b), 'bytes')
PY
tap 'افتح الدرج مع البيع النقدي'
tap 'جرّب الدرج'
printed 10
python3 - <<'PY'
b = open('printed.bin', 'rb').read()
assert b == bytes.fromhex('1b700019fa1b700119fa'), b[:40]
print('OK: drawer opens from Android')
PY
adb shell settings delete global overlay_display_devices
sleep 2
expect 'كيف وصّلت الطابعة'
adb shell input keyevent 4
sleep 1
adb shell input keyevent 4
sleep 1
adb shell input keyevent 4
sleep 1
tap 'الرئيسية'
expect 'مبيعات اليوم'

# 10) البيانات باقية بعد إغلاق التطبيق وفتحه
adb shell am force-stop $PKG
adb shell am start -W -n $PKG/.MainActivity | tee start2.txt
echo "WARM_START_MS=$(grep -o 'TotalTime: [0-9]*' start2.txt | grep -o '[0-9]*')"
sleep 4
# الفتح القادم: ما زال في فترة التجربة الحرة، فيفتح على المحل مباشرة
expect 'Shop1'

# 11) الترخيص: لافتة التجربة على الرئيسية تفتح صفحة الاشتراك (رقم الجهاز وكود التفعيل)
tap 'تجربة مجانية'
expect 'رقم هذا الجهاز'
expect 'اشترك عبر واتساب'
adb shell input keyevent 4
sleep 2

# 12) الحماية: نفس الـ APK بعد إعادة توقيعه بمفتاح آخر (ما يفعله من يعدّل الكود) يجب أن يرفض العمل
APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)apksigner"
rm -f other.jks
keytool -genkeypair -keystore other.jks -storepass 123456 -keypass 123456 -alias x -keyalg RSA -keysize 2048 -validity 10 -dname "CN=x" >/dev/null 2>&1
"$APKSIGNER" sign --ks other.jks --ks-pass pass:123456 --key-pass pass:123456 --out tampered.apk daftara-cashier.apk
adb uninstall $PKG >/dev/null
adb install tampered.apk >/dev/null
adb shell am start -W -n $PKG/.MainActivity >/dev/null
expect 'نسخة غير أصلية'
echo "OK: re-signed APK refuses to run"
echo "smoke test passed"
