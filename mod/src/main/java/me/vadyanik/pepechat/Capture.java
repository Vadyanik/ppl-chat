package me.vadyanik.pepechat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.serialization.JsonOps;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.ComponentSerialization;

import java.util.UUID;
import java.util.regex.Pattern;

/** Turns incoming server chat into upload records; drops anything private. */
public final class Capture {
	/** "[Вы → Ник]: ...", "[Ник → Вы]: ..." and any other "[A → B]" private-message header. */
	private static final Pattern DM = Pattern.compile("^.{0,16}?\\[[^\\]\\[]{0,48}(?:→|->|⇨|⟶|»)[^\\]\\[]{0,48}\\]");
	/** Personal notices from the server that only this player sees. */
	private static final Pattern PERSONAL = Pattern.compile("^(?:\\W{0,4})(?:Вы |Вам |Вас |Ваш|Ваше|Ваша|Ваши|Твой |Тебе |У вас |\\[Друзья\\]|PepeLand • Друзья|● |○ |Страница \\d+/\\d+)|• Был в сети|\\[Удалить\\]");
	/** Join / leave spam: "[+] Nick" and "[-] Nick". */
	private static final Pattern JOIN_LEAVE = Pattern.compile("^\\W{0,3}\\[[+-]\\]\\W{0,3}[A-Za-z0-9_]{1,20}$");

	private static volatile String tabHeader = "";
	private static volatile String tabFooter = "";
	private static volatile String world = null;

	private Capture() {
	}

	public static void onMessage(ClientPacketListener listener, Component content, String kind, UUID sender) {
		if (!PepeChat.active()) {
			return;
		}
		try {
			String text = content.getString();
			if (text.isBlank() || isPrivate(text, kind)) {
				return;
			}
			String json = null;
			try {
				JsonElement el = ComponentSerialization.CODEC
						.encodeStart(listener.registryAccess().createSerializationContext(JsonOps.INSTANCE), content)
						.result().orElse(null);
				if (el != null) {
					json = el.toString();
				}
			} catch (Throwable ignored) {
			}
			if (json != null && json.contains("commands.message.display")) {
				return; // vanilla /msg
			}
			JsonObject m = new JsonObject();
			m.addProperty("t", System.currentTimeMillis());
			m.addProperty("text", text);
			if (json != null) {
				m.addProperty("json", json);
			}
			m.addProperty("kind", kind);
			if (world != null) {
				m.addProperty("world", world);
			}
			if (sender != null) {
				m.addProperty("sender", sender.toString());
			}
			PepeChat.uploader().enqueue(m);
		} catch (Throwable t) {
			PepeChat.LOG.debug("capture failed", t);
		}
	}

	static boolean isPrivate(String text, String kind) {
		String t = text.replace("￼", "").strip();
		if (kind.contains("msg_command") || kind.contains("whisper")) {
			return true;
		}
		if (t.startsWith("✉") || DM.matcher(t).find()) {
			return true;
		}
		if (PERSONAL.matcher(t).find()) {
			return true;
		}
		return JOIN_LEAVE.matcher(t).matches();
	}

	public static void onTabList(Component header, Component footer) {
		tabHeader = header == null ? "" : header.getString();
		tabFooter = footer == null ? "" : footer.getString();
		String w = parseWorld(tabHeader);
		if (w == null) {
			w = parseWorld(tabFooter);
		}
		if (w != null) {
			world = w;
		}
	}

	/** The tab-list header has a line like "Мир: Ресурсы #2". */
	static String parseWorld(String s) {
		for (String line : s.split("\n")) {
			int i = line.indexOf("Мир:");
			if (i >= 0) {
				String name = line.substring(i + 4).replaceAll("[^A-Za-zА-Яа-яЁё #0-9]", "").replaceAll("\\s+", " ").strip();
				if (!name.isEmpty()) {
					return name;
				}
			}
		}
		return null;
	}

	public static String world() {
		return world;
	}

	public static String tabHeader() {
		return tabHeader;
	}

	public static String tabFooter() {
		return tabFooter;
	}

	public static void reset() {
		tabHeader = "";
		tabFooter = "";
		world = null;
	}
}
