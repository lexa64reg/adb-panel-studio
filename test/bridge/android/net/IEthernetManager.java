package android.net;

import android.os.IBinder;

public interface IEthernetManager {
    String[] getAvailableInterfaces();
    IpConfiguration getConfiguration(String iface);
    void setConfiguration(String iface, IpConfiguration configuration);

    final class Stub {
        public static final IEthernetManager fake = new IEthernetManager() {
            private IpConfiguration saved = new IpConfiguration();
            { saved.httpProxy = "keep-the-existing-proxy"; }
            public String[] getAvailableInterfaces() { return new String[] {"eth0", "eth1"}; }
            private IpConfiguration copy(IpConfiguration source) {
                IpConfiguration copy = new IpConfiguration();
                copy.setIpAssignment(source.getIpAssignment());
                copy.setStaticIpConfiguration(source.getStaticIpConfiguration());
                copy.httpProxy = source.httpProxy;
                return copy;
            }
            public IpConfiguration getConfiguration(String iface) {
                return "eth0".equals(iface) ? copy(saved) : new IpConfiguration();
            }
            public void setConfiguration(String iface, IpConfiguration config) {
                if (Boolean.getBoolean("fixture.denyWrites")) throw new SecurityException("Ethernet writes are restricted");
                if (!"eth0".equals(iface)) throw new AssertionError("Unexpected write to " + iface);
                if (!"keep-the-existing-proxy".equals(config.httpProxy)) throw new AssertionError("Proxy setting changed");
                saved = copy(config);
            }
        };
        public static IEthernetManager asInterface(IBinder binder) { return fake; }
    }
}
