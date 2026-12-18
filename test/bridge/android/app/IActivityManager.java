package android.app;

import android.content.res.Configuration;
import android.os.LocaleList;

public final class IActivityManager {
    private LocaleList saved = LocaleList.forLanguageTags("en-US");
    public Configuration getConfiguration() {
        Configuration config = new Configuration();
        config.setLocales(saved);
        return config;
    }
    public void updatePersistentConfiguration(Configuration config) {
        if (Boolean.getBoolean("fixture.denyWrites")) throw new SecurityException();
        if (!config.userSetLocale) throw new AssertionError();
        saved = config.getLocales();
    }
}
