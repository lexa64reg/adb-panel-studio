package android.content;

import android.os.IBinder;

public interface IClipboard {
    void setPrimaryClip(ClipData data, String caller, String attribution, int user, int display);
    class Stub {
        public static IClipboard asInterface(IBinder binder) {
            if (binder == null) throw new IllegalStateException();
            return (data, caller, attribution, user, display) -> {
                if (Boolean.getBoolean("fixture.denyWrites")) throw new SecurityException();
                if (user != 10 || display != 0 || !caller.equals("com.android.shell") || attribution != null)
                    throw new AssertionError();
                if (!data.text.equals("\u041f\u0440\u0438\u0432\u0435\u0442!\n\u4e00\ud83d\udc4b"))
                    throw new AssertionError();
            };
        }
    }
}
