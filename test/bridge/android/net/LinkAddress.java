package android.net;

import java.net.InetAddress;

public final class LinkAddress {
    private final InetAddress address;
    private final int prefix;
    public LinkAddress(InetAddress address, int prefix) { this.address = address; this.prefix = prefix; }
    public InetAddress getAddress() { return address; }
    public int getPrefixLength() { return prefix; }
}
