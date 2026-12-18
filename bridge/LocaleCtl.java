package adbpanel;

import java.lang.reflect.InvocationTargetException;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/** Request Android's persistent configuration change as shell. The system enforces permissions. */
public final class LocaleCtl {
    private static final String PREFIX = "ADB_PANEL_LOCALE ";
    private static final String DENIED = "ACCESS";

    private static Object service() throws Exception {
        try {
            return Class.forName("android.app.ActivityManager").getMethod("getService").invoke(null);
        } catch (NoSuchMethodException legacy) {
            return Class.forName("android.app.ActivityManagerNative").getMethod("getDefault").invoke(null);
        }
    }

    private static int activeUser() throws Exception {
        return (Integer) Class.forName("android.app.ActivityManager").getMethod("getCurrentUser").invoke(null);
    }

    private static String tags(Object config) throws Exception {
        Object list = config.getClass().getMethod("getLocales").invoke(config);
        String value = (String) list.getClass().getMethod("toLanguageTags").invoke(list);
        if (value == null || !value.matches("[A-Za-z0-9,-]+")) throw new UnsupportedOperationException();
        return value;
    }

    private static void validate(String value) {
        Set<Locale> seen = new HashSet<Locale>();
        String[] parts = value.split(",", -1);
        if (parts.length > 32 || value.length() > 1024) throw new IllegalArgumentException();
        for (String part : parts) {
            Locale locale = new Locale.Builder().setLanguageTag(part).build();
            if (locale.getLanguage().isEmpty() || !seen.add(locale)) throw new IllegalArgumentException();
        }
    }

    private static String execute(String[] args) throws Exception {
        boolean write = args.length == 3 && "set".equals(args[0]);
        if (!write && !(args.length == 1 && "get".equals(args[0]))) throw new IllegalArgumentException();
        // Persistent changes apply to the calling user. ADB shell runs as user 0.
        if (activeUser() != 0) return "USER";
        Object am = service();
        Class<?> api = Class.forName("android.app.IActivityManager");
        Object config = api.getMethod("getConfiguration").invoke(am);
        String before = tags(config);
        if (!write) return "OK " + before;
        if (!before.equals(args[1])) return "STALE";
        validate(args[2]);
        Class<?> type = Class.forName("android.content.res.Configuration");
        Class<?> list = Class.forName("android.os.LocaleList");
        Object requested = list.getMethod("forLanguageTags", String.class).invoke(null, args[2]);
        type.getMethod("setLocales", list).invoke(config, requested);
        type.getField("userSetLocale").setBoolean(config, true);
        if (activeUser() != 0) return "USER";
        api.getMethod("updatePersistentConfiguration", type).invoke(am, config);
        return "SUBMITTED";
    }

    public static void main(String[] args) {
        String result;
        try {
            result = execute(args);
        } catch (Throwable problem) {
            while (problem instanceof InvocationTargetException && problem.getCause() != null) problem = problem.getCause();
            result = problem instanceof SecurityException ? DENIED
                : problem instanceof IllegalArgumentException || problem instanceof java.util.IllformedLocaleException
                    ? "INPUT" : "UNAVAILABLE";
        }
        System.out.println(PREFIX + result);
        if (!result.startsWith("OK ") && !"SUBMITTED".equals(result)) System.exit(2);
    }
}
