package android.os;

public final class ServiceManager {
    public static IBinder getService(String name) {
        return "ethernet".equals(name) && !Boolean.getBoolean("fixture.noEthernet") ? new IBinder() {} : null;
    }
}
