import adbpanel.EthernetCtl;

public final class BridgeExercise {
    public static void main(String[] args) {
        EthernetCtl.main(new String[] {"list"});
        EthernetCtl.main(new String[] {"get", "eth0"});
        EthernetCtl.main(new String[] {"static", "eth0", "192.168.10.50", "24", "192.168.10.1", "1.1.1.1,2001:4860:4860::8888", "panel.test"});
        EthernetCtl.main(new String[] {"get", "eth0"});
        EthernetCtl.main(new String[] {"get", "eth1"});
        EthernetCtl.main(new String[] {"static", "eth0", "192.168.10.51", "24", "", ""});
        EthernetCtl.main(new String[] {"get", "eth0"});
        EthernetCtl.main(new String[] {"dhcp", "eth0"});
        EthernetCtl.main(new String[] {"get", "eth0"});
    }
}
