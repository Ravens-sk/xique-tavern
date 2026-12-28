package com.ravenssk.xique;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 手机版里替代电脑版 server.js 的小服务：
 * 托管前端页面 + 把请求转发给模型（/api/chat）+ 配置 + 保存文件。
 * 只监听 127.0.0.1，手机上的 WebView 访问它。
 */
public class LocalServer {

    private final Context ctx;
    private ServerSocket server;
    private int port;
    private volatile boolean running;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final String version;

    private static final String PREFS = "xique_cfg";
    private static final String APP_DIR = "喜鹊酒馆";

    public LocalServer(Context context) {
        this.ctx = context.getApplicationContext();
        String v = "1.3.0";
        try {
            PackageInfo pi = this.ctx.getPackageManager().getPackageInfo(this.ctx.getPackageName(), 0);
            if (pi.versionName != null) v = pi.versionName;
        } catch (Exception e) { /* 用默认 */ }
        this.version = v;
    }

    public int start() throws IOException {
        // 固定端口：localStorage 是按「协议+主机+端口」存的，端口变了数据就没了
        ServerSocket s = null;
        for (int i = 0; i < 20 && s == null; i++) {
            try {
                s = new ServerSocket(8787 + i, 50, InetAddress.getByName("127.0.0.1"));
            } catch (IOException e) { s = null; }
        }
        if (s == null) throw new IOException("本地端口都被占用");
        server = s;
        port = server.getLocalPort();
        running = true;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        final Socket s = server.accept();
                        pool.submit(new Runnable() {
                            @Override
                            public void run() { handle(s); }
                        });
                    } catch (Exception e) {
                        if (running) { /* 继续 */ }
                    }
                }
            }
        }, "xique-http");
        t.setDaemon(true);
        t.start();
        return port;
    }

    public int getPort() { return port; }

    public void stop() {
        running = false;
        try { if (server != null) server.close(); } catch (Exception e) { /* 忽略 */ }
        pool.shutdownNow();
    }

    /* ---------------- HTTP 基础 ---------------- */

    private void handle(Socket s) {
        try {
            s.setSoTimeout(180000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = new BufferedOutputStream(s.getOutputStream());
            String reqLine = readLine(in);
            if (reqLine == null) { s.close(); return; }
            String[] parts = reqLine.split(" ");
            String method = parts.length > 0 ? parts[0] : "GET";
            String path = parts.length > 1 ? parts[1] : "/";
            int qi = path.indexOf('?');
            if (qi >= 0) path = path.substring(0, qi);

            Map<String, String> headers = new HashMap<String, String>();
            String line;
            while ((line = readLine(in)) != null && line.length() > 0) {
                int i = line.indexOf(':');
                if (i > 0) headers.put(line.substring(0, i).trim().toLowerCase(Locale.ROOT), line.substring(i + 1).trim());
            }
            int len = 0;
            try { len = Integer.parseInt(headers.get("content-length") == null ? "0" : headers.get("content-length")); } catch (Exception e) { len = 0; }
            byte[] body = new byte[Math.max(0, Math.min(len, 32 * 1024 * 1024))];
            int off = 0;
            while (off < body.length) {
                int n = in.read(body, off, body.length - off);
                if (n < 0) break;
                off += n;
            }
            if (off < body.length) {
                byte[] cut = new byte[off];
                System.arraycopy(body, 0, cut, 0, off);
                body = cut;
            }

            if (path.startsWith("/api/")) {
                route(method, path, body, out);
            } else {
                serveStatic(path, out);
            }
            out.flush();
            try { s.close(); } catch (Exception e) { /* 忽略 */ }
        } catch (Exception e) {
            try { s.close(); } catch (Exception ignored) { /* 忽略 */ }
        }
    }

    private String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') buf.write(c);
        }
        if (c == -1 && buf.size() == 0) return null;
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private void send(OutputStream out, int code, String reason, String contentType, byte[] data) throws IOException {
        StringBuilder h = new StringBuilder();
        h.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        h.append("Content-Type: ").append(contentType).append("\r\n");
        h.append("Content-Length: ").append(data.length).append("\r\n");
        h.append("Cache-Control: no-store\r\n");
        h.append("Connection: close\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.UTF_8));
        out.write(data);
        out.flush();
    }

    private void sendJson(OutputStream out, JSONObject obj) throws IOException {
        send(out, 200, "OK", "application/json; charset=utf-8", obj.toString().getBytes(StandardCharsets.UTF_8));
    }

    private void sendError(OutputStream out, int code, String msg) throws IOException {
        JSONObject o = new JSONObject();
        try { o.put("error", msg); } catch (Exception e) { /* 忽略 */ }
        send(out, code, "ERR", "application/json; charset=utf-8", o.toString().getBytes(StandardCharsets.UTF_8));
    }

    /* ---------------- 静态文件 ---------------- */

    private void serveStatic(String path, OutputStream out) throws IOException {
        if (path == null || path.length() == 0) path = "/";
        if (path.endsWith("/")) path = path + "index.html";
        if (path.contains("..")) { sendError(out, 404, "not found"); return; }
        String asset = "www" + path;
        InputStream is;
        try {
            is = ctx.getAssets().open(asset);
        } catch (IOException e) {
            sendError(out, 404, "not found");
            return;
        }
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] tmp = new byte[8192];
        int n;
        while ((n = is.read(tmp)) > 0) buf.write(tmp, 0, n);
        is.close();
        String mime = "application/octet-stream";
        String low = path.toLowerCase(Locale.ROOT);
        if (low.endsWith(".html") || low.endsWith(".htm")) mime = "text/html; charset=utf-8";
        else if (low.endsWith(".js") || low.endsWith(".mjs")) mime = "text/javascript; charset=utf-8";
        else if (low.endsWith(".css")) mime = "text/css; charset=utf-8";
        else if (low.endsWith(".json")) mime = "application/json; charset=utf-8";
        else if (low.endsWith(".png")) mime = "image/png";
        else if (low.endsWith(".jpg") || low.endsWith(".jpeg")) mime = "image/jpeg";
        else if (low.endsWith(".svg")) mime = "image/svg+xml";
        else if (low.endsWith(".ico")) mime = "image/x-icon";
        send(out, 200, "OK", mime, buf.toByteArray());
    }

    /* ---------------- 路由 ---------------- */

    private void route(String method, String path, byte[] body, OutputStream out) throws IOException {
        JSONObject req = new JSONObject();
        if (body != null && body.length > 0) {
            try { req = new JSONObject(new String(body, StandardCharsets.UTF_8)); } catch (Exception e) { req = new JSONObject(); }
        }
        try {
            if (path.equals("/api/health")) {
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("port", port);
                o.put("version", version);
                sendJson(out, o);
                return;
            }
            if (path.equals("/api/version")) {
                JSONObject o = new JSONObject();
                o.put("version", version);
                sendJson(out, o);
                return;
            }
            if (path.equals("/api/config")) {
                if ("GET".equals(method)) {
                    send(out, 200, "OK", "application/json; charset=utf-8", readConfig().toString().getBytes(StandardCharsets.UTF_8));
                } else {
                    JSONObject cfg = readConfig();
                    java.util.Iterator<String> it = req.keys();
                    while (it.hasNext()) { String k = it.next(); cfg.put(k, req.opt(k)); }
                    saveConfig(cfg);
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    sendJson(out, o);
                }
                return;
            }
            if (path.equals("/api/models")) { models(out, req); return; }
            if (path.equals("/api/ping")) { ping(out, req); return; }
            if (path.equals("/api/chat")) { chat(out, req); return; }
            if (path.equals("/api/backup")) {
                if ("GET".equals(method)) {
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("dir", "06-备份");
                    o.put("files", new JSONArray());
                    sendJson(out, o);
                } else {
                    backup(out, req);
                }
                return;
            }
            if (path.equals("/api/save")) { save(out, req); return; }
            sendError(out, 404, "not found");
        } catch (Exception e) {
            sendError(out, 500, String.valueOf(e.getMessage()));
        }
    }

    /* ---------------- 配置 ---------------- */

    private JSONObject defaultConfig() {
        JSONObject o = new JSONObject();
        try {
            o.put("provider", "magpie");
            o.put("baseURL", "");
            o.put("chatPath", "/chat/completions");
            o.put("apiKey", "");
            o.put("model", "");
            o.put("modelIfEmpty", "auto");
            o.put("extraHeaders", new JSONObject());
            o.put("stream", true);
            o.put("temperature", 0.9);
            o.put("topP", 0.95);
            o.put("maxTokens", 4096);
            o.put("outWords", "1200");
            o.put("presencePenalty", 0.3);
            o.put("frequencyPenalty", 0.3);
            o.put("contextTokens", 65536);
            o.put("scanDepth", 4);
            o.put("wiRecursive", true);
            o.put("systemExtra", "");
        } catch (Exception e) { /* 忽略 */ }
        return o;
    }

    private SharedPreferences prefs() {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private JSONObject readConfig() {
        try {
            String s = prefs().getString("cfg", "");
            if (s != null && s.length() > 0) return new JSONObject(s);
        } catch (Exception e) { /* 忽略 */ }
        JSONObject d = defaultConfig();
        saveConfig(d);
        return d;
    }

    private void saveConfig(JSONObject cfg) {
        try { prefs().edit().putString("cfg", cfg.toString()).apply(); } catch (Exception e) { /* 忽略 */ }
    }

    /* ---------------- 工具 ---------------- */

    private String joinUrl(String base, String path) {
        String b = base == null ? "" : base.trim();
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        String p = path == null ? "" : path.trim();
        if (p.startsWith("http://") || p.startsWith("https://")) return p;
        if (!p.startsWith("/")) p = "/" + p;
        return b + p;
    }

    private HttpURLConnection open(String url, Map<String, String> headers, String method, int readTimeout) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(10000);
        c.setReadTimeout(readTimeout);
        c.setInstanceFollowRedirects(true);
        if (headers != null) {
            for (Map.Entry<String, String> e : headers.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
        }
        return c;
    }

    private static String readAllText(InputStream is) throws IOException {
        if (is == null) return "";
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] tmp = new byte[8192];
        int n;
        while ((n = is.read(tmp)) > 0) buf.write(tmp, 0, n);
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private Map<String, String> authHeaders(JSONObject cfg, String key) {
        Map<String, String> h = new HashMap<String, String>();
        JSONObject eh = cfg.optJSONObject("extraHeaders");
        if (eh != null) {
            java.util.Iterator<String> it = eh.keys();
            while (it.hasNext()) { String k = it.next(); h.put(k, eh.optString(k)); }
        }
        if (key != null && key.length() > 0) h.put("Authorization", "Bearer " + key);
        return h;
    }

    private String effectiveKey(JSONObject cfg, JSONObject body) {
        String bk = body.optString("apiKey", "");
        if (bk != null && bk.length() > 0) return bk;
        return cfg.optString("apiKey", "");
    }

    private String effectiveBase(JSONObject cfg, JSONObject body) {
        String b = body.optString("baseURL", "");
        if (b == null || b.trim().length() == 0) b = cfg.optString("baseURL", "");
        return b == null ? "" : b.trim();
    }

    private JSONArray parseModelList(String text) throws Exception {
        JSONArray out = new JSONArray();
        JSONObject j = new JSONObject(text);
        JSONArray list = j.optJSONArray("data");
        if (list == null) list = j.optJSONArray("models");
        if (list == null) return out;
        for (int i = 0; i < list.length(); i++) {
            Object m = list.get(i);
            JSONObject o = new JSONObject();
            if (m instanceof String) { o.put("id", m); o.put("owned_by", ""); }
            else if (m instanceof JSONObject) {
                JSONObject mo = (JSONObject) m;
                String id = mo.optString("id", mo.optString("name", mo.optString("model", "")));
                if (id.length() > 0) { o.put("id", id); o.put("owned_by", mo.optString("owned_by", "")); }
                else continue;
            } else continue;
            out.put(o);
        }
        return out;
    }

    /* ---------------- /api/models ---------------- */

    private void models(OutputStream out, JSONObject body) throws IOException {
        JSONObject cfg = readConfig();
        String provider = body.optString("provider", cfg.optString("provider", "magpie"));
        if ("mock".equals(provider)) {
            JSONObject o = new JSONObject();
            try {
                JSONArray arr = new JSONArray();
                JSONObject m = new JSONObject();
                m.put("id", "magpie-mock");
                m.put("owned_by", "本地演示");
                arr.put(m);
                o.put("ok", true);
                o.put("models", arr);
            } catch (Exception e) { /* 忽略 */ }
            sendJson(out, o);
            return;
        }
        String base = effectiveBase(cfg, body);
        String key = effectiveKey(cfg, body);
        HttpURLConnection c = null;
        try {
            c = open(joinUrl(base, "/models"), authHeaders(cfg, key), "GET", 10000);
            int code = c.getResponseCode();
            String text = readAllText(code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream());
            JSONObject o = new JSONObject();
            if (code < 200 || code >= 300) {
                o.put("ok", false);
                o.put("error", "HTTP " + code + " " + (text.length() > 200 ? text.substring(0, 200) : text));
                o.put("baseURL", base);
            } else {
                o.put("ok", true);
                o.put("models", parseModelList(text));
            }
            sendJson(out, o);
        } catch (Exception e) {
            JSONObject o = new JSONObject();
            try { o.put("ok", false); o.put("error", String.valueOf(e.getMessage())); o.put("baseURL", base); } catch (Exception ignored) { }
            sendJson(out, o);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /* ---------------- /api/ping ---------------- */

    private void ping(OutputStream out, JSONObject body) throws IOException {
        JSONObject cfg = readConfig();
        String provider = body.optString("provider", cfg.optString("provider", "magpie"));
        JSONObject o = new JSONObject();
        try {
            if ("mock".equals(provider)) {
                o.put("ok", true);
                o.put("detail", "本地演示模型，无需联网");
                sendJson(out, o);
                return;
            }
            String base = effectiveBase(cfg, body);
            String key = effectiveKey(cfg, body);
            long t0 = System.currentTimeMillis();
            HttpURLConnection c = open(joinUrl(base, "/models"), authHeaders(cfg, key), "GET", 10000);
            int code = c.getResponseCode();
            String text = readAllText(code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream());
            o.put("ok", code == 200);
            o.put("status", code);
            o.put("ms", System.currentTimeMillis() - t0);
            JSONArray names = new JSONArray();
            try {
                JSONArray models = parseModelList(text);
                for (int i = 0; i < models.length() && i < 40; i++) names.put(models.getJSONObject(i).optString("id"));
                o.put("models", names);
            } catch (Exception e) { /* 非 JSON 也算连通 */ }
            if (code != 200) o.put("raw", text.length() > 600 ? text.substring(0, 600) : text);
            c.disconnect();
            sendJson(out, o);
        } catch (Exception e) {
            try { o.put("ok", false); o.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
            sendJson(out, o);
        }
    }

    /* ---------------- /api/chat ---------------- */

    private void chat(OutputStream out, JSONObject body) throws IOException {
        JSONObject cfg = readConfig();
        String provider = body.optString("provider", cfg.optString("provider", "magpie"));
        if ("mock".equals(provider)) { mockStream(out); return; }

        String base = effectiveBase(cfg, body);
        if (base.length() == 0) { sendError(out, 400, "未配置 baseURL，请在设置里填写模型地址"); return; }

        String chatPath = body.optString("chatPath", cfg.optString("chatPath", "/chat/completions"));
        String url = joinUrl(base, chatPath);
        String key = effectiveKey(cfg, body);
        String model = body.has("model") ? body.optString("model", "") : cfg.optString("model", "");
        boolean stream = body.optBoolean("stream", true);

        JSONObject payload = new JSONObject();
        try {
            payload.put("messages", body.optJSONArray("messages") != null ? body.optJSONArray("messages") : new JSONArray());
            payload.put("stream", stream);
            payload.put("temperature", body.has("temperature") ? body.optDouble("temperature", 0.9) : cfg.optDouble("temperature", 0.9));
            payload.put("top_p", body.has("topP") ? body.optDouble("topP", 0.95) : cfg.optDouble("topP", 0.95));
            payload.put("max_tokens", body.has("maxTokens") ? body.optInt("maxTokens", 4096) : cfg.optInt("maxTokens", 4096));
            payload.put("presence_penalty", body.has("presencePenalty") ? body.optDouble("presencePenalty", 0.3) : cfg.optDouble("presencePenalty", 0.3));
            payload.put("frequency_penalty", body.has("frequencyPenalty") ? body.optDouble("frequencyPenalty", 0.3) : cfg.optDouble("frequencyPenalty", 0.3));
            if (model != null && model.trim().length() > 0) payload.put("model", model.trim());
            else {
                String def = cfg.optString("modelIfEmpty", "");
                if (def.trim().length() > 0 && !"auto".equals(def.trim())) payload.put("model", def.trim());
            }
            JSONObject extra = body.optJSONObject("extra");
            if (extra != null) {
                java.util.Iterator<String> it = extra.keys();
                while (it.hasNext()) { String k = it.next(); payload.put(k, extra.opt(k)); }
            }
        } catch (Exception e) { /* 忽略 */ }

        Map<String, String> headers = authHeaders(cfg, key);
        headers.put("Content-Type", "application/json");
        headers.put("Accept-Encoding", "identity");
        HttpURLConnection c = null;
        InputStream up = null;
        try {
            c = open(url, headers, "POST", 120000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            OutputStream os = c.getOutputStream();
            os.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            os.flush();
            os.close();

            int code = c.getResponseCode();
            if (code < 200 || code >= 300) {
                String err = readAllText(c.getErrorStream());
                JSONObject o = new JSONObject();
                o.put("error", "上游返回 " + code);
                o.put("detail", err.length() > 2000 ? err.substring(0, 2000) : err);
                o.put("url", url);
                send(out, 502, "Bad Gateway", "application/json; charset=utf-8", o.toString().getBytes(StandardCharsets.UTF_8));
                return;
            }
            String ct = c.getContentType();
            ct = ct == null ? "" : ct.toLowerCase(Locale.ROOT);
            up = c.getInputStream();

            if (ct.contains("application/json")) {
                String raw = readAllText(up);
                String content = "";
                String modelEcho = "";
                try {
                    JSONObject j = new JSONObject(raw);
                    JSONArray ch = j.optJSONArray("choices");
                    if (ch != null && ch.length() > 0) {
                        JSONObject c0 = ch.optJSONObject(0);
                        if (c0 != null) {
                            JSONObject msg = c0.optJSONObject("message");
                            if (msg != null) content = msg.optString("content", "");
                            if (content.length() == 0) content = c0.optString("text", "");
                        }
                    }
                    if (content.length() == 0) content = j.optString("content", j.optString("response", ""));
                    modelEcho = j.optString("model", "");
                } catch (Exception e) { content = raw; }
                writeSseHeaders(out);
                JSONObject delta = new JSONObject();
                delta.put("model", modelEcho);
                JSONArray deltaChoices = new JSONArray();
                JSONObject c1 = new JSONObject();
                JSONObject d = new JSONObject();
                d.put("content", content);
                c1.put("delta", d);
                c1.put("model", modelEcho);
                deltaChoices.put(c1);
                delta.put("choices", deltaChoices);
                out.write(("data: " + delta.toString() + "\n\n").getBytes(StandardCharsets.UTF_8));
                out.write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                return;
            }

            writeSseHeaders(out);
            byte[] buf = new byte[4096];
            int n;
            while ((n = up.read(buf)) > 0) {
                out.write(buf, 0, n);
                out.flush();
            }
            out.flush();
        } catch (Exception e) {
            try {
                JSONObject o = new JSONObject();
                o.put("error", "连接模型失败：" + e.getMessage());
                o.put("url", url);
                send(out, 502, "Bad Gateway", "application/json; charset=utf-8", o.toString().getBytes(StandardCharsets.UTF_8));
            } catch (Exception ignored) { }
        } finally {
            try { if (up != null) up.close(); } catch (Exception e) { /* 忽略 */ }
            if (c != null) c.disconnect();
        }
    }

    private void writeSseHeaders(OutputStream out) throws IOException {
        String h = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: text/event-stream; charset=utf-8\r\n"
                + "Cache-Control: no-cache, no-transform\r\n"
                + "Connection: close\r\n\r\n";
        out.write(h.getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private void mockStream(OutputStream out) throws IOException {
        writeSseHeaders(out);
        String text = "（这是手机版的本地演示回复。\n\n在设置里填上模型地址和密钥后，同一句话就会由你的模型来写。）";
        try {
            JSONObject o = new JSONObject();
            JSONArray ch = new JSONArray();
            JSONObject c0 = new JSONObject();
            JSONObject d = new JSONObject();
            d.put("content", text);
            c0.put("delta", d);
            c0.put("model", "magpie-mock");
            ch.put(c0);
            o.put("choices", ch);
            o.put("model", "magpie-mock");
            out.write(("data: " + o.toString() + "\n\n").getBytes(StandardCharsets.UTF_8));
            out.write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Exception e) { /* 忽略 */ }
    }

    /* ---------------- 保存文件（例如到「下载/喜鹊酒馆/…」） ---------------- */

    private static String safeName(String s) {
        if (s == null || s.trim().length() == 0) s = "未命名";
        s = s.replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").replaceAll("^\\.+", "");
        if (s.length() > 120) s = s.substring(0, 120);
        return s;
    }

    private String dirFor(String kind) {
        if ("card".equals(kind)) return "02-角色卡";
        if ("worldbook".equals(kind)) return "03-世界书";
        if ("preset".equals(kind)) return "05-预设";
        if ("backup".equals(kind)) return "06-备份";
        return "04-对话记录";
    }

    private String saveBytesToDownloads(String subDir, String name, String mime, byte[] data) throws IOException {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, name);
            v.put(MediaStore.Downloads.MIME_TYPE, mime);
            v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + APP_DIR + "/" + subDir);
            ContentResolver cr = ctx.getContentResolver();
            Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new IOException("无法创建文件");
            OutputStream os = cr.openOutputStream(uri);
            if (os == null) throw new IOException("无法写入文件");
            os.write(data);
            os.close();
            return Environment.DIRECTORY_DOWNLOADS + "/" + APP_DIR + "/" + subDir + "/" + name;
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), APP_DIR + "/" + subDir);
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, name);
            FileOutputStream fos = new FileOutputStream(f);
            fos.write(data);
            fos.close();
            return "Download/" + APP_DIR + "/" + subDir + "/" + name;
        }
    }

    private void save(OutputStream out, JSONObject body) throws IOException {
        try {
            String kind = body.optString("kind", "chat");
            String sub = dirFor(kind);
            String name = safeName(body.optString("name", ""));
            if (!name.matches(".*\\.[A-Za-z0-9]{1,8}$")) {
                if ("card".equals(kind) || "preset".equals(kind) || "worldbook".equals(kind)) name = name + ".json";
                else name = name + ".md";
            }
            byte[] data;
            String mime;
            if (body.has("contentBase64")) {
                data = Base64.decode(body.optString("contentBase64"), Base64.DEFAULT);
                if (name.toLowerCase(Locale.ROOT).endsWith(".png")) mime = "image/png";
                else if (name.toLowerCase(Locale.ROOT).endsWith(".json")) mime = "application/json";
                else mime = "application/octet-stream";
            } else {
                data = body.optString("content", "").getBytes(StandardCharsets.UTF_8);
                if (name.toLowerCase(Locale.ROOT).endsWith(".json")) mime = "application/json";
                else if (name.toLowerCase(Locale.ROOT).endsWith(".md")) mime = "text/markdown";
                else mime = "text/plain";
            }
            String path = saveBytesToDownloads(sub, name, mime, data);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("path", path);
            o.put("dir", sub);
            sendJson(out, o);
        } catch (Exception e) {
            sendError(out, 500, String.valueOf(e.getMessage()));
        }
    }

    private void backup(OutputStream out, JSONObject body) throws IOException {
        try {
            SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd'T'HH-mm-ss", Locale.ROOT);
            fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
            String stamp = fmt.format(new Date());
            String text = body.toString(2);
            String name = "tavern-" + stamp + ".json";
            String path = saveBytesToDownloads("06-备份", name, "application/json", text.getBytes(StandardCharsets.UTF_8));
            // latest.json（同名不覆盖；MediaStore 会自动改名）
            try { saveBytesToDownloads("06-备份", "latest.json", "application/json", text.getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) { }
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("file", path);
            o.put("size", text.length());
            o.put("count", 1);
            sendJson(out, o);
        } catch (Exception e) {
            sendError(out, 500, String.valueOf(e.getMessage()));
        }
    }
}
