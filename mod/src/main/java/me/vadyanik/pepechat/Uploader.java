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
	private static final long FLUSH_MS = 250;
	private static final long PRESENCE_MS = 15_000;
	/** How often the tab list is compared with what the site knows; changes are sent right away. */
	private static final long ONLINE_CHECK_MS = 1_000;
	private static final long PLAYERS_FULL_MS = 120_000;
	private static final int MAX_QUEUE = 3000;

	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
	private final ScheduledExecutorService exec = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "PepeChat uploader");
		t.setDaemon(true);
		return t;
	});
	/** A chat line captured on the game thread; serialized on the uploader thread. */
	record Pending(long t, String text, Component content, String kind, String world, java.util.UUID sender,
			net.minecraft.resources.RegistryOps<JsonElement> ops) {
		JsonObject toJson() {
			JsonObject m = new JsonObject();
			m.addProperty("t", t);
			m.addProperty("text", text);
			try {
				ComponentSerialization.CODEC.encodeStart(ops, content).result().ifPresent(el -> m.addProperty("json", el.toString()));
			} catch (Throwable ignored) {
			}
			m.addProperty("kind", kind);
			if (world != null) {
				m.addProperty("world", world);
			}
			if (sender != null) {
				m.addProperty("sender", sender.toString());
			}
			return m;
		}
	}

	private final ConcurrentLinkedQueue<Pending> queue = new ConcurrentLinkedQueue<>();
	private final AtomicInteger generation = new AtomicInteger();

	private volatile String token;
	private volatile boolean authInFlight;
	private volatile long nextAuthAt;
	private volatile long backoffUntil;
	private volatile String pendingNotice; // latest version to tell the player about
	private volatile String pendingChangelog; // what changed up to that version
	private static final long FEED_MS = 2_000;
	private volatile long feedAfter; // last message id seen from the other worlds' feed
	private volatile boolean feedInFlight;
	private volatile boolean feedOn; // the site says this player picked at least one world
	private long lastFeed;
	private boolean noticeShown;
	private volatile String standing = "ok"; // trust status the site reports
	private String standingShown = "ok";
	private volatile boolean joinCounted; // the first auth of a connection counts as a server join
	private volatile int loginHint; // join count to mention when suggesting a site login

	private long lastFlush;
	private long lastPresence;
	private long lastPlayersSent;
	private int lastPlayersHash;
	private long lastOnlineCheck;
	private volatile java.util.Set<String> lastNames; // who the site thinks is online here
	private volatile String lastNamesWorld;
	private volatile boolean presenceInFlight;
	private boolean flushing;

	/** New connection to the server (not a switch between its worlds). */
	public void start() {
		noticeShown = false;
		pendingNotice = null; // may be left from code that ran before an in-place update
		pendingChangelog = null;
		standingShown = "ok";
		joinCounted = false;
		loginHint = 0;
		feedAfter = 0;
		lastFeed = 0;
		feedOn = false;
		generation.incrementAndGet();
		queue.clear();
		token = null;
		nextAuthAt = 0;
		backoffUntil = 0;
		lastPresence = 0;
		lastPlayersSent = 0;
		lastPlayersHash = 0;
		lastNames = null;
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

	public void enqueue(Pending message) {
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
		if (!presenceInFlight && mc.getConnection() != null) {
			if (now - lastPresence >= PRESENCE_MS) {
				lastPresence = now;
				lastOnlineCheck = now;
				presence(mc.getConnection(), now);
			} else if (now - lastOnlineCheck >= ONLINE_CHECK_MS) {
				lastOnlineCheck = now;
				onlineChanges(mc.getConnection(), now);
			}
		}
		// once per connection, and again if it gets worse during the session
		if (mc.player != null && !standing.equals(standingShown)) {
			if ("suspect".equals(standing) || "blocked".equals(standing)) {
				Standing.show(mc, standing);
			}
			standingShown = standing;
		}
		if (feedOn && !feedInFlight && now - lastFeed >= FEED_MS && mc.getConnection() != null) {
			lastFeed = now;
			feed(mc);
		}
		if (loginHint > 0 && mc.player != null) {
			LoginHint.show(mc, loginHint);
			loginHint = 0;
		}
		String notice = pendingNotice;
		if (notice != null && !noticeShown && mc.player != null) {
			noticeShown = true;
			if (compareVersions(notice, PepeChat.VERSION) <= 0) {
				pendingNotice = null;
				return;
			}
			Nag.show(mc, notice, pendingChangelog);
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
				body.addProperty("join", !joinCounted);
				JsonObject res = post("/api/auth/verify", body, null, gen);
				if (res == null || !res.has("token")) {
					throw new IllegalStateException("verify failed");
				}
				if (gen == generation.get()) {
					// a new session on the site knows nothing about the tab list yet
					lastPlayersHash = 0;
					lastNames = null;
					token = res.get("token").getAsString();
					joinCounted = true;
					readLatest(res);
					JsonElement hint = res.get("loginHint");
					if (hint != null && hint.isJsonPrimitive()) {
						loginHint = hint.getAsInt();
					}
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
		JsonElement mo = res.get("mods");
		if (mo != null && mo.isJsonPrimitive()) {
			TabFooter.setMods(mo.getAsInt());
		}
		JsonElement fo = res.get("feed");
		if (fo != null && fo.isJsonPrimitive()) {
			boolean on = fo.getAsBoolean();
			if (on && !feedOn) {
				feedAfter = 0; // turned on (maybe on the site): start from now
			}
			feedOn = on;
		}
		JsonElement cl = res.get("changelog");
		if (cl != null && cl.isJsonPrimitive()) {
			pendingChangelog = cl.getAsString();
		}
		JsonElement latest = res.get("latest");
		if (latest != null && latest.isJsonPrimitive()) {
			String v = latest.getAsString();
			pendingNotice = compareVersions(v, PepeChat.VERSION) > 0 ? v : null;
		}
	}

	private void flush() {
		List<Pending> batch = new ArrayList<>();
		Pending m;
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
				for (Pending pm : batch) {
					JsonObject o = pm.toJson();
					// vanilla /msg is private
					if (!(o.has("json") && o.get("json").getAsString().contains("commands.message.display"))) {
						arr.add(o);
					}
				}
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

	/** Tab entry captured on the game thread; turned into JSON on the uploader thread. */
	private record TabEntry(String name, java.util.UUID uuid, int order, Component display, com.mojang.authlib.properties.PropertyMap props) {
	}

	// uploader-thread caches: skins never change for a uuid, display names rarely do
	private final java.util.Map<java.util.UUID, String> skinCache = new java.util.HashMap<>();
	private java.util.IdentityHashMap<Component, String> displayCache = new java.util.IdentityHashMap<>();

	/** Game thread: when somebody joined or left this world, sends just the names, without waiting for the full list. */
	private void onlineChanges(ClientPacketListener conn, long now) {
		if (!Capture.settled(now)) {
			return;
		}
		java.util.Set<String> names = new java.util.HashSet<>();
		for (PlayerInfo info : conn.getListedOnlinePlayers()) {
			names.add(info.getProfile().name());
		}
		String world = Capture.world();
		if (names.isEmpty() || (names.equals(lastNames) && world.equals(lastNamesWorld))) {
			return;
		}
		String header = Capture.tabHeader();
		String footer = Capture.tabFooter();
		int gen = generation.get();
		String t = token;
		presenceInFlight = true;
		exec.execute(() -> {
			try {
				JsonObject body = new JsonObject();
				body.addProperty("world", world);
				body.addProperty("header", header);
				body.addProperty("footer", footer);
				body.addProperty("version", PepeChat.VERSION);
				body.add("names", namesJson(names));
				JsonObject res = post("/api/presence", body, t, gen);
				if (res != null && gen == generation.get()) {
					lastNames = names;
					lastNamesWorld = world;
					readLatest(res);
				}
			} finally {
				presenceInFlight = false;
			}
		});
	}

	private static JsonArray namesJson(java.util.Set<String> names) {
		JsonArray arr = new JsonArray();
		names.forEach(arr::add);
		return arr;
	}

	/** Game thread: only copies references, all real work happens on the uploader thread. */
	private void presence(ClientPacketListener conn, long now) {
		List<TabEntry> entries = new ArrayList<>();
		for (PlayerInfo info : conn.getListedOnlinePlayers()) {
			entries.add(new TabEntry(info.getProfile().name(), info.getProfile().id(), info.getTabListOrder(),
					info.getTabListDisplayName(), info.getProfile().properties()));
		}
		var ops = conn.registryAccess().createSerializationContext(JsonOps.INSTANCE);
		String world = Capture.world();
		boolean settled = Capture.settled(now);
		String header = Capture.tabHeader();
		String footer = Capture.tabFooter();
		int gen = generation.get();
		String t = token;
		presenceInFlight = true;
		exec.execute(() -> {
			try {
				JsonObject body = new JsonObject();
				if (world != null) {
					body.addProperty("world", world);
				}
				body.addProperty("header", header);
				body.addProperty("footer", footer);
				body.addProperty("version", PepeChat.VERSION);
				JsonArray players = new JsonArray();
				var nextCache = new java.util.IdentityHashMap<Component, String>();
				for (TabEntry e : entries) {
					JsonObject p = new JsonObject();
					p.addProperty("name", e.name());
					p.addProperty("uuid", e.uuid().toString());
					p.addProperty("order", e.order());
					if (e.display() != null) {
						String json = displayCache.get(e.display());
						if (json == null) {
							json = ComponentSerialization.CODEC.encodeStart(ops, e.display()).result().map(JsonElement::toString).orElse(null);
						}
						if (json != null) {
							nextCache.put(e.display(), json);
							p.addProperty("display", json);
						}
					}
					String skin = skinCache.computeIfAbsent(e.uuid(), u -> skinUrl(e.props()));
					if (skin != null && !skin.isEmpty()) {
						p.addProperty("skin", skin);
					}
					players.add(p);
				}
				displayCache = nextCache;
				long at = System.currentTimeMillis();
				int hash = players.toString().hashCode();
				boolean full = hash != lastPlayersHash || at - lastPlayersSent >= PLAYERS_FULL_MS;
				if (full) {
					body.add("players", players);
				}
				java.util.Set<String> names = new java.util.HashSet<>();
				for (TabEntry e : entries) {
					names.add(e.name());
				}
				if (settled && !names.isEmpty()) {
					body.add("names", namesJson(names));
				}
				if (skinCache.size() > 5000) {
					skinCache.clear();
				}
				JsonObject res = post("/api/presence", body, t, gen);
				if (res != null && gen == generation.get()) {
					// only now: a list that never arrived has to be sent again
					if (full) {
						lastPlayersHash = hash;
						lastPlayersSent = at;
					}
					if (settled) {
						lastNames = names;
						lastNamesWorld = world;
					}
					readLatest(res);
				}
			} finally {
				presenceInFlight = false;
			}
		});
	}

	/** Game thread: asks the site for new messages from the other worlds. */
	private void feed(Minecraft mc) {
		feedInFlight = true;
		var ops = mc.getConnection().registryAccess().createSerializationContext(JsonOps.INSTANCE);
		int gen = generation.get();
		String t = token;
		exec.execute(() -> {
			try {
				JsonObject body = new JsonObject();
				body.addProperty("after", feedAfter);
				JsonObject res = post("/api/feed", body, t, gen);
				if (res == null || gen != generation.get()) {
					return;
				}
				boolean first = feedAfter == 0;
				if (res.has("last")) {
					feedAfter = Math.max(feedAfter, res.get("last").getAsLong());
				}
				if (first || !res.has("messages")) {
					return;
				}
				for (JsonElement el : res.getAsJsonArray("messages")) {
					JsonObject m = el.getAsJsonObject();
					String world = m.has("world") && !m.get("world").isJsonNull() ? m.get("world").getAsString() : "?";
					String text = m.get("text").getAsString();
					String json = m.has("json") && !m.get("json").isJsonNull() ? m.get("json").getAsString() : null;
					OtherChats.show(mc, ops, world, text, json);
				}
			} catch (Throwable e) {
				PepeChat.LOG.debug("feed failed", e);
			} finally {
				feedInFlight = false;
			}
		});
	}

	/** Changes or just reads the world choice; the callback gets the site's answer (null on failure). */
	public void feedWorlds(JsonObject action, java.util.function.Consumer<JsonObject> done) {
		int gen = generation.get();
		exec.execute(() -> {
			JsonObject res = null;
			try {
				for (int i = 0; i < 20 && token == null && gen == generation.get(); i++) {
					Thread.sleep(500);
				}
				if (token != null) {
					res = post("/api/feed/worlds", action, token, gen);
					if (res != null && res.has("worlds")) {
						boolean any = false;
						for (JsonElement w : res.getAsJsonArray("worlds")) {
							any |= w.getAsJsonObject().get("on").getAsBoolean();
						}
						if (any && !feedOn) {
							feedAfter = 0; // start from now, not from the last time it was on
						}
						feedOn = any;
					}
				}
			} catch (Throwable ignored) {
			}
			done.accept(res);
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

	private static String skinUrl(com.mojang.authlib.properties.PropertyMap props) {
		try {
			for (Property prop : props.get("textures")) {
				String json = new String(Base64.getDecoder().decode(prop.value()), StandardCharsets.UTF_8);
				JsonObject tex = JsonParser.parseString(json).getAsJsonObject().getAsJsonObject("textures");
				if (tex != null && tex.has("SKIN")) {
					return tex.getAsJsonObject("SKIN").get("url").getAsString();
				}
			}
		} catch (Throwable ignored) {
		}
		return ""; // cached as "no skin"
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
