package android.net;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;

public final class StaticIpConfiguration {
    private LinkAddress ipAddress;
    private InetAddress gateway;
    private String domains;
    private final List<InetAddress> dns = new ArrayList<>();
    public LinkAddress getIpAddress() { return ipAddress; }
    public InetAddress getGateway() { return gateway; }
    public String getDomains() { return domains; }
    public List<InetAddress> getDnsServers() { return dns; }

    public static final class Builder {
        private final StaticIpConfiguration value = new StaticIpConfiguration();
        public Builder setIpAddress(LinkAddress address) { value.ipAddress = address; return this; }
        public Builder setGateway(InetAddress gateway) { value.gateway = gateway; return this; }
        public Builder setDomains(String domains) { value.domains = domains; return this; }
        public Builder setDnsServers(Iterable<InetAddress> servers) {
            for (InetAddress ip : servers) value.dns.add(ip);
            return this;
        }
        public StaticIpConfiguration build() { return value; }
    }
}
