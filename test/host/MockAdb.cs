using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Threading;

public static class MockAdb {
    static string StatePath { get { return Environment.GetEnvironmentVariable("ADB_PANEL_MOCK_STATE"); } }
    static Dictionary<string,string> State() {
        return File.ReadAllLines(StatePath).Where(x => x.Contains("=")).Select(x => x.Split(new char[]{'='}, 2)).ToDictionary(x => x[0], x => x[1]);
    }
    static string Get(Dictionary<string,string> s, string key, string fallback="") { return s.ContainsKey(key) ? s[key] : fallback; }
    static void Save(Dictionary<string,string> s) { File.WriteAllLines(StatePath, s.Select(x => x.Key + "=" + x.Value)); }
    static int Lan(List<string> a, Dictionary<string,string> s) {
        const string prefix = "ADB_PANEL_LAN ";
        if (a[0] == "list") { Console.WriteLine(prefix + "{\"ok\":true,\"interfaces\":[\"eth0\"],\"setterPresent\":true}"); return 0; }
        if (a.Count < 2 || a[1] != "eth0") return 43;
        if (a[0] == "get") {
            string mode = Get(s, "LanMode", "DHCP");
            string detail = mode == "DHCP" ? ",\"ip\":null,\"prefix\":null,\"gateway\":null,\"dns\":[]"
                : ",\"ip\":\"" + s["LanIp"] + "\",\"prefix\":" + s["LanPrefix"] + ",\"gateway\":\"" + s["LanGateway"]
                + "\",\"dns\":" + (s["LanDns"] == "" ? "[]" : "[\"" + s["LanDns"].Replace(",", "\",\"") + "\"]");
            Console.WriteLine(prefix + "{\"ok\":true,\"setterPresent\":true,\"iface\":\"eth0\",\"mode\":\"" + mode + "\"" + detail + ",\"domains\":null}");
            return 0;
        }
        if (a[0] == "static" && a.Count >= 6) {
            s["LanMode"] = "STATIC"; s["LanIp"] = a[2]; s["LanPrefix"] = a[3]; s["LanGateway"] = a[4]; s["LanDns"] = a[5];
        } else if (a[0] == "dhcp") s["LanMode"] = "DHCP";
        else return 43;
        Save(s);
        Console.WriteLine(prefix + "{\"ok\":true,\"submitted\":true}");
        return 0;
    }
    static List<string> Shell(string command) {
        var result = new List<string>(); var token = new StringBuilder(); char quote = '\0'; bool started = false;
        foreach (char c in command) {
            if (quote != '\0') { if (c == quote) quote = '\0'; else token.Append(c); started = true; }
            else if (c == '\'' || c == '"') { quote = c; started = true; }
            else if (Char.IsWhiteSpace(c)) { if (started) { result.Add(token.ToString()); token.Clear(); started = false; } }
            else { token.Append(c); started = true; }
        }
        if (started) result.Add(token.ToString()); return result;
    }
    public static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        if (String.IsNullOrEmpty(StatePath)) { Console.Error.WriteLine("Mock state missing"); return 99; }
        var s = State(); var a = new List<string>(args);
        string logPath = Environment.GetEnvironmentVariable("ADB_PANEL_MOCK_LOG");
        if (!String.IsNullOrEmpty(logPath)) {
            using (var logLock = new Mutex(false, "ADBPanelStudioMockHostCallLog")) {
                logLock.WaitOne();
                try { File.AppendAllText(logPath, String.Join("|", args) + "\n"); }
                finally { logLock.ReleaseMutex(); }
            }
        }
        if (a.Count > 0 && a[0] == "echoargs") {
            foreach (var value in a.Skip(1)) Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(value)));
            return 0;
        }
        if (a.Count == 2 && a[1] == "screen.test:5555" && (a[0] == "connect" || a[0] == "disconnect")) {
            s["NetworkReady"] = a[0] == "connect" ? "1" : "0";
            Save(s);
            Console.WriteLine(a[0] + " " + a[1]);
            return 0;
        }
        if (a.Count > 0 && a[0] == "devices") {
            Console.WriteLine("List of devices attached\nMOCK_SERIAL\tdevice");
            if (Get(s, "NetworkReady") == "1") Console.WriteLine("screen.test:5555\tdevice model:Demo_TV");
            if (Get(s, "Multiple") == "1") Console.WriteLine("OTHER_SERIAL\tdevice");
            return 0;
        }
        if (a.Count > 1 && a[0] == "-s") {
            if (a[1] != "MOCK_SERIAL" && a[1] != "screen.test:5555") { Console.Error.WriteLine("unknown mock transport"); return 1; }
            a.RemoveRange(0, 2);
        }
        if (a.Count == 1 && a[0] == "get-state") { Console.WriteLine("device"); return 0; }
        if (a.SequenceEqual(new[]{"exec-out","screencap","-p"})) {
            byte[] data = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
            Console.OpenStandardOutput().Write(data,0,data.Length); return 0;
        }
        if (a.Count > 1 && a[0]=="logcat" && a[1]=="-v") {
            while(true){ Console.WriteLine("12-16 12:00:00.000  123  123 I Studio: logcat test"); Thread.Sleep(150); }
        }
        if (a.Count == 3 && a[0] == "pull") { File.WriteAllBytes(a[2], Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlWQAAAAASUVORK5CYII=")); Console.WriteLine("1 file pulled"); return 0; }
        if (a.Count == 3 && a[0] == "push") { return File.Exists(a[1]) && (a[2].StartsWith("/data/local/tmp/adb-panel-lan-") || a[2].StartsWith("/data/local/tmp/adb-panel-locale-")) ? 0 : 43; }
        if (a.SequenceEqual(new[]{"shell", "-T", "sh"})) {
            var input = Shell(Console.In.ReadToEnd());
            if (!input.SequenceEqual(new[]{"exec", "cmd", "wifi", "connect-network", "Panel Test Wi-Fi", "wpa2", "fixture-wifi-pass&123"})) {
                Console.Error.WriteLine("Mock Wi-Fi connection rejected"); return 43;
            }
            s["WifiSsid"] = input[4]; Save(s);
            Console.WriteLine("Connection initiated"); return 0;
        }
        if (a.Count != 2 || a[0] != "shell") { Console.Error.WriteLine("Unhandled mock adb invocation"); return 42; }
        a = Shell(a[1]); string command = String.Join(" ", a);
        if (command.Contains("@@ADB_STUDIO_CPU")) { Console.WriteLine("@@ADB_STUDIO_MEM\nMemTotal: 1048576 kB\nMemAvailable: 524288 kB");return 0; }
        if (command == "getprop ro.build.version.sdk") { Console.WriteLine("30");return 0; }
        if (command == "getprop ro.product.model") { Console.WriteLine("Studio test");return 0; }
        if (command == "id -u") { Console.WriteLine("2000");return 0; }
        if (command == "cmd wifi help") {
            Console.WriteLine("Wi-Fi commands:\n  status\n  start-scan\n  list-scan-results\n  list-networks\n  connect-network <ssid> open|owe|wpa2|wpa3 [<passphrase>]\n    -h - hidden network\n  set-wifi-enabled enabled|disabled");
            return 0;
        }
        if (command == "cmd wifi start-scan") return 0;
        if (command == "cmd wifi list-scan-results") {
            Console.WriteLine("BSSID              Frequency  RSSI  Age(sec)   SSID                 Flags\n22:11:33:44:55:66  5180       -49   0.1        Panel Test Wi-Fi     [WPA2-PSK-CCMP][ESS]");
            return 0;
        }
        if (command == "cmd wifi status") {
            Console.WriteLine("Wifi is enabled");
            if (s.ContainsKey("WifiSsid")) Console.WriteLine("Wifi is connected to \"" + s["WifiSsid"] + "\"");
            return 0;
        }
        if (command == "ip -o link show dev eth0") {
            Console.WriteLine("3: eth0: <BROADCAST,UP> mtu 1500 link/ether 62:22:11:33:44:55 brd ff:ff:ff:ff:ff:ff"); return 0;
        }
        if (command == "ip -o -4 addr show dev eth0") {
            string addr = Get(s, "LanMode", "DHCP") == "STATIC" ? s["LanIp"] + "/" + s["LanPrefix"] : "192.168.10.100/24";
            Console.WriteLine("3: eth0    inet " + addr + " scope global eth0"); return 0;
        }
        if (a.Count == 3 && a[0] == "chmod" && a[1] == "444" && (a[2].StartsWith("/data/local/tmp/adb-panel-lan-") || a[2].StartsWith("/data/local/tmp/adb-panel-locale-"))) return 0;
        if (a.Count >= 6 && a[0] == "env" && a[1].StartsWith("CLASSPATH=/data/local/tmp/adb-panel-locale-") && a[2] == "app_process" && a[4] == "adbpanel.LocaleCtl") {
            string current = Get(s, "Locale", "en-US");
            if (a[5] == "get") { Console.WriteLine("ADB_PANEL_LOCALE OK " + current); return 0; }
            if (a[5] == "set" && a.Count == 8 && a[6] == current) {
                s["Locale"] = a[7]; Save(s);
                Console.WriteLine("ADB_PANEL_LOCALE SUBMITTED"); return 0;
            }
            return 43;
        }
        if (command == "am get-config") { Console.WriteLine("config: en-rUS-ldltr-sw600dp"); return 0; }
        if (command == "settings --user 0 get system system_locales") { Console.WriteLine(Get(s, "Locale", "en-US")); return 0; }
        if (command == "settings get global wifi_always_requested") { Console.WriteLine("null"); return 0; }
        if (command == "cmd locale help") { Console.WriteLine("cmd: Can't find service: locale"); return 0; }
        if (a.Count >= 6 && a[0] == "env" && a[1].StartsWith("CLASSPATH=/data/local/tmp/adb-panel-lan-") && a[2] == "app_process" && a[4] == "adbpanel.EthernetCtl") return Lan(a.Skip(5).ToList(), s);
        if (command == "logcat -b all -v threadtime") { while (true) { Console.WriteLine("12-16 12:00:00.000  123  123 I Display: mock transition log"); System.Threading.Thread.Sleep(60); } }
        if (command == "dmesg -w" || command == "dmesg") { Console.Error.WriteLine("dmesg: Permission denied"); return 1; }
        if (command == "getprop") { Console.WriteLine("[ro.product.model]: [Mock Panel]\n[ro.board.platform]: [test]\n[ro.build.version.release]: [11]"); return 0; }
        if (command == "am get-current-user") { Console.WriteLine(Get(s, "User", "0")); return 0; }
        if (command == "monkey -p com.example.player -c android.intent.category.LAUNCHER 1" ||
            command == "monkey -p com.example.player -c android.intent.category.LEANBACK_LAUNCHER 1") {
            Console.WriteLine("Events injected: 1"); return 0;
        }
        if (a.Count >= 2 && a[0] == "wm" && (a[1] == "size" || a[1] == "density")) {
            string kind = a[1], key = kind == "size" ? "Size" : "Density";
            if (a.Count == 2) {
                Console.WriteLine("Physical " + kind + ": " + Get(s,key+"Base", kind == "size" ? "3840x2160" : "320"));
                if (Get(s,key+"Override") != "") Console.WriteLine("Override " + kind + ": " + s[key+"Override"]);
                return 0;
            }
            if (kind == "density" && Get(s,"FailDensity") == "1") {
                s["FailDensity"] = "0"; Save(s); Console.WriteLine("Error: mocked density permission failure"); return 0;
            }
            if (kind == "size" && Get(s,"IgnoreSize") == "1") { s["IgnoreSize"] = "0"; Save(s); return 0; }
            s[key+"Override"] = a[2] == "reset" ? "" : a[2]; Save(s); return 0;
        }
        string[] packages = new string[]{"com.android.settings", "com.example.player", "com.example.disabled"};
        if (a.Count >= 3 && a[0] == "pm" && a[1] == "list" && a[2] == "packages") {
            foreach (string p in packages) {
                if (a.Contains("-s") && !p.StartsWith("com.android.")) continue;
                if (a.Contains("-3") && p.StartsWith("com.android.")) continue;
                if (a.Contains("-e") && p.EndsWith("disabled")) continue;
                if (a.Contains("-d") && !p.EndsWith("disabled")) continue;
                Console.WriteLine("package:" + (a.Contains("-f") ? "/data/app/~~Ab==/"+p+"-X==/base.apk=" : "") + p);
            }
            return 0;
        }
        if (a.Count >= 3 && a[0] == "cmd" && a[1] == "package" && a[2] == "query-activities") {
            if (a.Contains("android.intent.action.VIEW")) { Console.WriteLine("com.android.chrome/.Main\norg.mozilla.firefox/.App"); return 0; }
            Console.WriteLine(a.Contains("android.intent.category.LEANBACK_LAUNCHER") ? "com.example.player/.TvActivity" : "com.example.player/.MainActivity"); return 0;
        }
        if (a.Count >= 3 && a[0] == "cmd" && a[1] == "package" && a[2] == "resolve-activity") {
            if (a.Contains("android.intent.action.VIEW")) { Console.WriteLine("com.android.chrome/.Main"); return 0; }
            Console.WriteLine(a.Contains("android.intent.category.LEANBACK_LAUNCHER") ? "com.example.player/.TvActivity" : "com.example.player/.MainActivity"); return 0;
        }
        if (a.Count >= 2 && a[0] == "am" && a[1] == "start" && a.Contains("android.settings.ETHERNET_SETTINGS")) {
            Console.Error.WriteLine("Error: Activity not started, unable to resolve Intent"); return 1;
        }
        if (a.Count >= 2 && a[0] == "am" && a[1] == "start" && a.Contains("android.intent.action.VIEW") && !a.Contains("org.mozilla.firefox")) return 43;
        if (a.Count >= 2 && a[0] == "am" && a[1] == "start") { Console.WriteLine("Starting: Intent mock\nStatus: ok\nComplete"); return 0; }
        if (a.Count >= 1 && a[0] == "dumpsys") {
            if (a.Contains("thermalservice")) { Console.Error.WriteLine("Can't find service: thermalservice"); return 1; }
            Console.WriteLine(a.Contains("package") ? "versionCode=42 minSdk=23 targetSdk=34\nversionName=1.2.3" : "mock diagnostics"); return 0;
        }
        if (a.Count >= 1 && (new string[]{"getprop","settings","ip","uname","cat","df","ps","logcat","screencap","rm","cmd","pm","wm"}).Contains(a[0])) { Console.WriteLine("mock result"); return 0; }
        Console.Error.WriteLine("Unhandled mock shell: " + command); return 42;
    }
}
