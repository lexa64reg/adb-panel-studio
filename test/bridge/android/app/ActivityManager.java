package android.app;

public final class ActivityManager {
    private static final IActivityManager SERVICE = new IActivityManager();
    public static int getCurrentUser() { return Integer.getInteger("fixture.user", 0); }
    public static IActivityManager getService() { return SERVICE; }
}
