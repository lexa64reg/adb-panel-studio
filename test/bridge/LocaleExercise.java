import adbpanel.LocaleCtl;

public class LocaleExercise {
    public static void main(String[] args) {
        LocaleCtl.main(new String[]{"get"});
        LocaleCtl.main(new String[]{"set", "en-US", "ru-RU,en-GB"});
        LocaleCtl.main(new String[]{"get"});
        LocaleCtl.main(new String[]{"set", "ru-RU,en-GB", "en-US"});
        LocaleCtl.main(new String[]{"get"});
    }
}
