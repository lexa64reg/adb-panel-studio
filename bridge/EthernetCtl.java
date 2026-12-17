package adbpanel;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Small app_process entry point. The Android service enforces the caller's permissions. */
public final class EthernetCtl {
    private static final String PREFIX = "ADB_PANEL_LAN ";
    private final Class<?> api;
    private final Class<?> ipConfig;
    private final Object manager;
    private final Method get;
    private final Method set;
    private final boolean perInterface;

    private EthernetCtl() throws Exception {
        Class<?> binderClass = Class.forName("android.os.IBinder");
        Object binder = Class.forName("android.os.ServiceManager").getMethod("getService", String.class).invoke(null, "ethernet");
        if (binder == null) throw new UnsupportedOperationException("Ethernet service is absent");
        api = Class.forName("android.net.IEthernetManager");
        ipConfig = Class.forName("android.net.IpConfiguration");
        manager = Class.forName("android.net.IEthernetManager$Stub").getMethod("asInterface", binderClass).invoke(null, binder);
        if (manager == null) throw new UnsupportedOperationException("Ethernet service is unavailable");
        Method getByInterface = optional(api, "getConfiguration", String.class);
        perInterface = getByInterface != null;
        get = perInterface ? getByInterface : api.getMethod("getConfiguration");
        set = perInterface ? optional(api, "setConfiguration", String.class, ipConfig) : optional(api, "setConfiguration", ipConfig);
    }

    private static Method optional(Class<?> cls, String name, Class<?>... types) {
        try { return cls.getMethod(name, types); } catch (NoSuchMethodException absent) { return null; }
    }

    private List<String> interfaces() throws Exception {
        Method method = optional(api, "getAvailableInterfaces");
        if (method == null) method = optional(api, "getInterfaceList");
        if (method == null) return new ArrayList<String>();
        Object result = method.invoke(manager);
        ArrayList<String> names = new ArrayList<String>();
        if (result instanceof String[]) names.addAll(Arrays.asList((String[]) result));
        else if (result instanceof Iterable<?>) for (Object name : (Iterable<?>) result) if (name instanceof String) names.add((String) name);
        names.removeAll(Arrays.asList("", null));
        return names;
    }

    private void checkInterface(String iface) throws Exception {
        if (!iface.matches("[A-Za-z0-9][A-Za-z0-9_.-]{0,62}")) throw new IllegalArgumentException("Invalid interface name");
        List<String> names = interfaces();
        if (!names.contains(iface) || (!perInterface && names.size() != 1)) {
            throw new UnsupportedOperationException("Interface is not an unambiguous managed Ethernet port");
        }
    }

    private Object configuration(String iface) throws Exception {
        Object current = perInterface ? get.invoke(manager, iface) : get.invoke(manager);
        if (current == null) throw new UnsupportedOperationException("Unable to read a complete configuration");
        return current;
    }

    private static Object read(Object object, String getter, String field) throws Exception {
        Method method = optional(object.getClass(), getter);
        return method == null ? object.getClass().getField(field).get(object) : method.invoke(object);
    }

    private static String quote(String s) {
        if (s == null) return "null";
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c < ' ') out.append(String.format("\\u%04x", (int) c));
            else out.append(c);
        }
        return out.append('"').toString();
    }

    private static String text(Object value) { return value == null ? null : value.toString(); }
    private static String array(List<String> values) {
        StringBuilder out = new StringBuilder("[");
        for (int i = 0; i < values.size(); i++) { if (i > 0) out.append(','); out.append(quote(values.get(i))); }
        return out.append(']').toString();
    }

    private static String addressString(Object value) {
        return value instanceof InetAddress ? ((InetAddress) value).getHostAddress() : null;
    }

    private String describe(String iface, Object current) throws Exception {
        String assignment = text(read(current, "getIpAssignment", "ipAssignment"));
        Object cfg = read(current, "getStaticIpConfiguration", "staticIpConfiguration");
        String address = null, gateway = null, domains = null;
        Integer prefix = null;
        ArrayList<String> dns = new ArrayList<String>();
        if ("STATIC".equals(assignment) && cfg != null) {
            Object link = read(cfg, "getIpAddress", "ipAddress");
            if (link != null) {
                address = addressString(link.getClass().getMethod("getAddress").invoke(link));
                prefix = (Integer) link.getClass().getMethod("getPrefixLength").invoke(link);
            }
            gateway = addressString(read(cfg, "getGateway", "gateway"));
            domains = text(read(cfg, "getDomains", "domains"));
            Object servers = read(cfg, "getDnsServers", "dnsServers");
            if (servers instanceof Iterable<?>) for (Object server : (Iterable<?>) servers) {
                String n = addressString(server); if (n != null) dns.add(n);
            }
        }
        return "{\"ok\":true,\"iface\":" + quote(iface) + ",\"mode\":" + quote(assignment) + ",\"ip\":" + quote(address)
            + ",\"prefix\":" + prefix + ",\"gateway\":" + quote(gateway) + ",\"dns\":" + array(dns)
            + ",\"domains\":" + quote(domains) + ",\"setterPresent\":" + (set != null) + "}";
    }

    private static InetAddress numeric(String value) throws Exception {
        if (value.indexOf(':') >= 0 && value.matches("[0-9A-Fa-f:.]+")) {
            InetAddress parsed = InetAddress.getByName(value);
            if (parsed instanceof Inet6Address) return parsed;
        } else if (value.matches("(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}")) {
            String[] pieces = value.split("\\."); byte[] raw = new byte[4];
            for (int i = 0; i < raw.length; i++) {
                int n = Integer.parseInt(pieces[i]); if (n > 255) throw new IllegalArgumentException("Invalid IPv4 address"); raw[i] = (byte) n;
            }
            return InetAddress.getByAddress(raw);
        }
        throw new IllegalArgumentException("Expected a numeric IP address");
    }

    @SuppressWarnings("unchecked")
    private static Object buildStatic(String[] args, Object current) throws Exception {
        InetAddress ip = numeric(args[2]);
        int prefix = Integer.parseInt(args[3]);
        if (ip.getAddress().length != 4 || prefix < 0 || prefix > 32 || ip.isAnyLocalAddress() || ip.isMulticastAddress() || ip.isLoopbackAddress()) {
            throw new IllegalArgumentException("Unsupported static IPv4 address or prefix");
        }
        InetAddress gateway = args[4].isEmpty() ? null : numeric(args[4]);
        if (gateway != null && (gateway.getAddress().length != 4 || gateway.equals(ip) || gateway.isAnyLocalAddress() || gateway.isLoopbackAddress() || gateway.isMulticastAddress())) {
            throw new IllegalArgumentException("Invalid IPv4 gateway");
        }
        ArrayList<InetAddress> dns = new ArrayList<InetAddress>();
        if (!args[5].isEmpty()) for (String value : args[5].split(",", -1)) {
            if (dns.size() >= 8) throw new IllegalArgumentException("Too many DNS addresses");
            InetAddress server = numeric(value);
            if (server.isAnyLocalAddress() || server.isMulticastAddress()) throw new IllegalArgumentException("Invalid DNS address");
            dns.add(server);
        }
        Object oldStatic = read(current, "getStaticIpConfiguration", "staticIpConfiguration");
        String domains = args.length == 7 ? args[6] : oldStatic == null ? null : text(read(oldStatic, "getDomains", "domains"));
        if (domains != null && domains.isEmpty()) domains = null;
        Class<?> linkClass = Class.forName("android.net.LinkAddress");
        Object link = linkClass.getConstructor(InetAddress.class, int.class).newInstance(ip, prefix);
        Class<?> staticClass = Class.forName("android.net.StaticIpConfiguration");
        Class<?> builderClass = null;
        try { builderClass = Class.forName("android.net.StaticIpConfiguration$Builder"); } catch (ClassNotFoundException legacy) { /* Legacy mutable configuration. */ }
        if (builderClass != null) {
            Method dnsSetter = optional(builderClass, "setDnsServers", Iterable.class);
            if (dnsSetter == null) dnsSetter = optional(builderClass, "setDnsServers", List.class);
            if (dnsSetter == null) throw new UnsupportedOperationException("Static address builder is not supported");
            Object builder = builderClass.getConstructor().newInstance();
            builderClass.getMethod("setIpAddress", linkClass).invoke(builder, link);
            if (gateway != null) builderClass.getMethod("setGateway", InetAddress.class).invoke(builder, gateway);
            dnsSetter.invoke(builder, dns);
            if (domains != null) builderClass.getMethod("setDomains", String.class).invoke(builder, domains);
            return builderClass.getMethod("build").invoke(builder);
        }
        Object config = staticClass.getConstructor().newInstance();
        staticClass.getField("ipAddress").set(config, link);
        staticClass.getField("gateway").set(config, gateway);
        ((List<InetAddress>) staticClass.getField("dnsServers").get(config)).addAll(dns);
        staticClass.getField("domains").set(config, domains);
        return config;
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private String execute(String[] args) throws Exception {
        if (args.length == 1 && "list".equals(args[0])) {
            return "{\"ok\":true,\"interfaces\":" + array(interfaces()) + ",\"setterPresent\":" + (set != null) + "}";
        }
        if (args.length < 2) throw new IllegalArgumentException("Expected an Ethernet operation and interface");
        final boolean reading = "get".equals(args[0]) && args.length == 2;
        final boolean dhcp = "dhcp".equals(args[0]) && args.length == 2;
        final boolean fixed = "static".equals(args[0]) && (args.length == 6 || args.length == 7);
        if (!reading && !dhcp && !fixed) throw new IllegalArgumentException("Unknown Ethernet operation");
        final String iface = args[1];
        checkInterface(iface);
        Object current = configuration(iface);
        if (reading) return describe(iface, current);
        if (set == null) throw new UnsupportedOperationException("Ethernet IP setter is absent");
        Object staticConfig = fixed ? buildStatic(args, current) : null;
        Class<? extends Enum> assignment = Class.forName("android.net.IpConfiguration$IpAssignment").asSubclass(Enum.class);
        Object mode = Enum.valueOf(assignment, dhcp ? "DHCP" : "STATIC");
        Method assign = optional(ipConfig, "setIpAssignment", assignment);
        Method setStatic = optional(ipConfig, "setStaticIpConfiguration", Class.forName("android.net.StaticIpConfiguration"));
        if (assign != null) assign.invoke(current, mode); else ipConfig.getField("ipAssignment").set(current, mode);
        if (setStatic != null) setStatic.invoke(current, staticConfig); else ipConfig.getField("staticIpConfiguration").set(current, staticConfig);
        // Keep the existing proxy fields intact. No ioctl, direct config-file writes or permission changes.
        if (perInterface) set.invoke(manager, iface, current); else set.invoke(manager, current);
        return "{\"ok\":true,\"submitted\":true}";
    }

    public static void main(String[] args) {
        try {
            System.out.println(PREFIX + new EthernetCtl().execute(args));
        } catch (Throwable original) {
            Throwable error = original;
            while (error instanceof InvocationTargetException && error.getCause() != null) error = error.getCause();
            String code = error instanceof SecurityException ? "ACCESS" : error instanceof IllegalArgumentException ? "INPUT" : "UNAVAILABLE";
            String reason = error.getClass().getSimpleName() + (error.getMessage() == null ? "" : ": " + error.getMessage());
            System.out.println(PREFIX + "{\"ok\":false,\"error\":" + quote(code) + ",\"reason\":" + quote(reason) + "}");
            System.exit(2);
        }
    }
}
