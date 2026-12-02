package me.vadyanik.pepechat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.authlib.properties.Property;
import com.mojang.serialization.JsonOps;
import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.client.User;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.client.multiplayer.PlayerInfo;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.ComponentSerialization;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.chat.Style;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** Sends captured chat and the tab list to the site. Everything network-related runs off the game thread. */
public final class Uploader {
	private static final long FLUSH_MS = 1000;
	private static final long PRESENCE_MS = 15_000;
	private static final long PLAYERS_FULL_MS = 120_000;
	private static final int MAX_QUEUE = 3000;

	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
	private final ScheduledExecutorService exec = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "PepeChat uploader");
		t.setDaemon(true);
		return t;
	});
	private final ConcurrentLinkedQueue<JsonObject> queue = new ConcurrentLinkedQueue<>();
	private final AtomicInteger generation = new AtomicInteger();

	private volatile String token;
	private volatile boolean authInFlight;
	private volatile long nextAuthAt;
	private volatile long backoffUntil;
	private volatile String pendingNotice; // latest version to tell the player about
	private boolean noticeShown;
	private volatile String standing = "ok"; // trust status the site reports
	private String standingShown = "ok";

	private long lastFlush;
	private long lastPresence;
	private long lastPlayersSent;
	private int lastPlayersHash;
	private boolean flushing;

	/** New connection to the server (not a switch between its worlds). */
	public void start() {
		noticeShown = false;
		standingShown = "ok";
		generation.incrementAndGet();
		queue.clear();
		token = null;
		nextAuthAt = 0;
		backoffUntil = 0;
		lastPresence = 0;
		lastPlayersSent = 0;
		lastPlayersHash = 0;
	}

	public void stop() {
		int gen = generation.incrementAndGet();
		String t = token;
		queue.clear();
		token = null;
		if (t != null) {
			exec.execute(() -> post("/api/bye", new JsonObject(), t, gen - 1));
		}
	}

	public void enqueue(JsonObject message) {
		if (queue.size() < MAX_QUEUE) {
			queue.add(message);
		}
	}

	/** Game thread. */
	public void tick(Minecraft mc) {
		long now = System.currentTimeMillis();
		if (token == null) {
			if (!authInFlight && now >= nextAuthAt) {
				authenticate(mc);
			}
			return;
		}
		if (now < backoffUntil) {
			return;
		}
		if (!flushing && !queue.isEmpty() && now - lastFlush >= FLUSH_MS) {
			lastFlush = now;
			flush();
		}
		if (now - lastPresence >= PRESENCE_MS && mc.getConnection() != null) {
			lastPresence = now;
			presence(mc.getConnection(), now);
		}
		// once per connection, and again if it gets worse during the session
		if (mc.player != null && !standing.equals(standingShown)) {
			if ("suspect".equals(standing) || "blocked".equals(standing)) {
				Standing.show(mc, standing);
			}
			standingShown = standing;
		}
		if (pendingNotice != null && !noticeShown && mc.player != null) {
			noticeShown = true;
			Nag.show(mc, pendingNotice);
		}
	}

	private void authenticate(Minecraft mc) {
		authInFlight = true;
		int gen = generation.get();
		User user = mc.getUser();
		exec.execute(() -> {
			try {
				JsonObject ch = post("/api/auth/challenge", new JsonObject(), null, gen);
				if (ch == null || !ch.has("serverId")) {
					throw new IllegalStateException("no challenge");
				}
				String serverId = ch.get("serverId").getAsString();
				mc.services().sessionService().joinServer(user.getProfileId(), user.getAccessToken(), serverId);
				JsonObject body = new JsonObject();
				body.addProperty("name", user.getName());
				body.addProperty("serverId", serverId);
				body.addProperty("version", PepeChat.VERSION);
				JsonObject res = post("/api/auth/verify", body, null, gen);
				if (res == null || !res.has("token")) {
					throw new IllegalStateException("verify failed");
				}
				if (gen == generation.get()) {
					token = res.get("token").getAsString();
					readLatest(res);
				}
			} catch (Throwable t) {
				PepeChat.LOG.info("[PepeChat] auth failed, retry later: {}", t.toString());
				nextAuthAt = System.currentTimeMillis() + 120_000;
			} finally {
				authInFlight = false;
			}
		});
	}

	private void readLatest(JsonObject res) {
		JsonElement st = res.get("standing");
		if (st != null && st.isJsonPrimitive()) {
			standing = st.getAsString();
		}
		JsonElement latest = res.get("latest");
		if (latest != null && latest.isJsonPrimitive()) {
			String v = latest.getAsString();
			if (compareVersions(v, PepeChat.VERSION) > 0) {
				pendingNotice = v;
			}
		}
	}

	private void flush() {
		List<JsonObject> batch = new ArrayList<>();
		JsonObject m;
		while (batch.size() < 200 && (m = queue.poll()) != null) {
			batch.add(m);
		}
		if (batch.isEmpty()) {
			return;
		}
		flushing = true;
		int gen = generation.get();
		String t = token;
		exec.execute(() -> {
			try {
				JsonObject body = new JsonObject();
				body.addProperty("now", System.currentTimeMillis());
				JsonArray arr = new JsonArray();
				batch.forEach(arr::add);
				body.add("msgs", arr);
				JsonObject res = post("/api/ingest", body, t, gen);
				if (res == null && gen == generation.get()) {
					// keep the messages and try again a bit later
					for (int i = batch.size() - 1; i >= 0; i--) {
						if (queue.size() < MAX_QUEUE) {
							queue.add(batch.get(i));
						}
					}
				} else if (res != null) {
					readLatest(res);
				}
			} finally {
				flushing = false;
			}
		});
	}

	private void presence(ClientPacketListener conn, long now) {
		JsonObject body = new JsonObject();
		String world = Capture.world();
		if (world != null) {
			body.addProperty("world", world);
		}
		body.addProperty("header", Capture.tabHeader());
		body.addProperty("footer", Capture.tabFooter());
		body.addProperty("version", PepeChat.VERSION);

		JsonArray players = new JsonArray();
		var ops = conn.registryAccess().createSerializationContext(JsonOps.INSTANCE);
		for (PlayerInfo info : conn.getListedOnlinePlayers()) {
			JsonObject p = new JsonObject();
			p.addProperty("name", info.getProfile().name());
			p.addProperty("uuid", info.getProfile().id().toString());
			p.addProperty("order", info.getTabListOrder());
			Component display = info.getTabListDisplayName();
			if (display != null) {
				ComponentSerialization.CODEC.encodeStart(ops, display).result()
						.ifPresent(el -> p.addProperty("display", el.toString()));
			}
			String skin = skinUrl(info);
			if (skin != null) {
				p.addProperty("skin", skin);
			}
			players.add(p);
		}
		int hash = players.toString().hashCode();
		if (hash != lastPlayersHash || now - lastPlayersSent >= PLAYERS_FULL_MS) {
			lastPlayersHash = hash;
			lastPlayersSent = now;
			body.add("players", players);
		}
		int gen = generation.get();
		String t = token;
		exec.execute(() -> {
			JsonObject res = post("/api/presence", body, t, gen);
			if (res != null) {
				readLatest(res);
			}
		});
	}

	/** Confirms a website login code; the callback runs on the uploader thread. */
	public void link(String code, java.util.function.Consumer<Boolean> done) {
		int gen = generation.get();
		exec.execute(() -> {
			boolean ok = false;
			for (int i = 0; i < 20 && token == null && gen == generation.get(); i++) {
				try {
					Thread.sleep(500); // still logging in to the site
				} catch (InterruptedException e) {
					break;
				}
			}
			String t = token;
			if (t != null) {
				JsonObject body = new JsonObject();
				body.addProperty("code", code);
				JsonObject res = post("/api/link", body, t, gen);
				ok = res != null && res.has("ok") && res.get("ok").getAsBoolean();
			}
			done.accept(ok);
		});
	}

	private static String skinUrl(PlayerInfo info) {
		try {
			for (Property prop : info.getProfile().properties().get("textures")) {
				String json = new String(Base64.getDecoder().decode(prop.value()), StandardCharsets.UTF_8);
				JsonObject tex = JsonParser.parseString(json).getAsJsonObject().getAsJsonObject("textures");
				if (tex != null && tex.has("SKIN")) {
					return tex.getAsJsonObject("SKIN").get("url").getAsString();
				}
			}
		} catch (Throwable ignored) {
		}
		return null;
	}

	/** Worker thread. Returns the parsed response, or null on any failure. */
	private JsonObject post(String path, JsonObject body, String auth, int gen) {
		if (gen != generation.get() && !path.equals("/api/bye")) {
			return null;
		}
		try {
			HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(PepeChat.SITE + path))
					.timeout(Duration.ofSeconds(15))
					.header("Content-Type", "application/json")
					.header("User-Agent", "PepeChat/" + PepeChat.VERSION)
					.POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8));
			if (auth != null) {
				b.header("Authorization", "Bearer " + auth);
			}
			HttpResponse<String> res = http.send(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
			if (res.statusCode() == 401 && auth != null && gen == generation.get()) {
				token = null; // session expired on the site: log in again
				return null;
			}
			if (res.statusCode() == 429 || res.statusCode() >= 500) {
				backoffUntil = System.currentTimeMillis() + 30_000;
				return null;
			}
			if (res.statusCode() / 100 != 2) {
				return null;
			}
			return JsonParser.parseString(res.body()).getAsJsonObject();
		} catch (Throwable t) {
			backoffUntil = System.currentTimeMillis() + 10_000;
			return null;
		}
	}

	static int compareVersions(String a, String b) {
		String[] x = a.replaceFirst("^v", "").split("[.+-]");
		String[] y = b.replaceFirst("^v", "").split("[.+-]");
		for (int i = 0; i < Math.max(x.length, y.length); i++) {
			int p = i < x.length ? parse(x[i]) : 0;
			int q = i < y.length ? parse(y[i]) : 0;
			if (p != q) {
				return Integer.compare(p, q);
			}
		}
		return 0;
	}

	private static int parse(String s) {
		try {
			return Integer.parseInt(s);
		} catch (NumberFormatException e) {
			return 0;
		}
	}
}
