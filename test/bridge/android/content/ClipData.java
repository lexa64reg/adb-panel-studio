package android.content;

public final class ClipData {
    public String text;
    public static ClipData newPlainText(CharSequence label, CharSequence text) {
        ClipData data = new ClipData();
        data.text = text.toString();
        return data;
    }
}
