package android.net;

public final class IpConfiguration {
    public enum IpAssignment { DHCP, STATIC }
    private IpAssignment assignment = IpAssignment.DHCP;
    private StaticIpConfiguration config;
    public String httpProxy;
    public IpAssignment getIpAssignment() { return assignment; }
    public void setIpAssignment(IpAssignment value) { assignment = value; }
    public StaticIpConfiguration getStaticIpConfiguration() { return config; }
    public void setStaticIpConfiguration(StaticIpConfiguration value) { config = value; }
}
