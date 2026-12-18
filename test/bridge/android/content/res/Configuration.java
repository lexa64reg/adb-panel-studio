package android.content.res;

import android.os.LocaleList;

public final class Configuration {
    public boolean userSetLocale;
    private LocaleList locales;
    public LocaleList getLocales() { return locales; }
    public void setLocales(LocaleList list) { locales = list; }
}
