package android.os;

public final class ServiceManager {
    public static IBinder getService(String name) {
        if ("clipboard".equals(name)) return new IBinder() {};
        return "ethernet".equals(name) && !Boolean.getBoolean("fixture.noEthernet") ? new IBinder() {} : null;
    }
}
