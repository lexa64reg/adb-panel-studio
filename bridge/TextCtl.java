package adbpanel;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Method;

/** Clipboard write only. Android checks the caller and target profile. No text in argv, files or output. */
public final class TextCtl {
    public static void main(String[] args) {
        try {
            String encoded = new BufferedReader(new InputStreamReader(System.in, "US-ASCII")).readLine();
            if (encoded == null || encoded.length() > 90000) throw new IllegalArgumentException();
            byte[] data = (byte[]) Class.forName("android.util.Base64").getMethod("decode", String.class, int.class).invoke(null, encoded, 0);
            String text = new String(data, "UTF-8");
            if (text.isEmpty() || text.length() > 16000) throw new IllegalArgumentException();
            Class<?> clip = Class.forName("android.content.ClipData");
            Object value = clip.getMethod("newPlainText", CharSequence.class, CharSequence.class).invoke(null, "ADB Device Studio", text);
            Object binder = Class.forName("android.os.ServiceManager").getMethod("getService", String.class).invoke(null, "clipboard");
            Object service = Class.forName("android.content.IClipboard$Stub").getMethod("asInterface", Class.forName("android.os.IBinder")).invoke(null, binder);
            for (Method method : Class.forName("android.content.IClipboard").getMethods()) {
                if (!method.getName().equals("setPrimaryClip")) continue;
                Class<?>[] params = method.getParameterTypes();
                if (params.length < 2 || params[0] != clip || params[1] != String.class) continue;
                Object[] values = new Object[params.length];
                values[0] = value;
                values[1] = "com.android.shell";
                int ints = 0;
                for (int i = 2; i < params.length; i++) {
                    if (params[i] == int.class) {
                        values[i] = ints++ == 0 ? Class.forName("android.app.ActivityManager").getMethod("getCurrentUser").invoke(null) : Integer.valueOf(0);
                    } else if (params[i] != String.class) throw new UnsupportedOperationException();
                }
                method.invoke(service, values);
                System.out.println("ADB_DEVICE_CLIP_WRITTEN");
                return;
            }
        } catch (Throwable ignored) { /* Do not echo sensitive clipboard data. */ }
        System.err.println("Clipboard unavailable");
        System.exit(2);
    }
}
