package me.vadyanik.pepechat;

import com.mojang.serialization.JsonOps;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.network.chat.Component;

import java.util.UUID;
import java.util.regex.Pattern;

/** Turns incoming server chat into upload records; drops anything private. */
public final class Capture {
	/** "[Вы → Ник]: ...", "[Ник → Вы]: ..." and any other "[A → B]" private-message header. */
	private static final Pattern DM = Pattern.compile("^.{0,16}?\\[[^\\]\\[]{0,48}(?:→|->|⇨|⟶|»)[^\\]\\[]{0,48}\\]");
	/** Personal notices from the server that only this player sees. */
	private static final Pattern PERSONAL = Pattern.compile("^(?:\\W{0,4})(?:Вы |Вам |Вас |Ваш|Ваше|Ваша|Ваши|Твой |Тебе |У вас |\\[Друзья\\]|PepeLand • Друзья|● |○ |Страница \\d+/\\d+)|• Был в сети|\\[Удалить\\]");

	private static volatile String tabHeader = "";
	private static volatile String tabFooter = "";
	private static volatile String world = null;
	private static volatile long worldSince; // when this world was entered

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
			// only references here: the JSON is built on the uploader thread
			PepeChat.uploader().enqueue(new Uploader.Pending(System.currentTimeMillis(), text, content, kind, world, sender,
					listener.registryAccess().createSerializationContext(JsonOps.INSTANCE)));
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
		// join/leave lines ("[+] Nick") are sent too: the site hides them unless the viewer turns them on
		return PERSONAL.matcher(t).find();
	}

	public static void onTabList(Component header, Component footer) {
		tabHeader = header == null ? "" : header.getString();
		tabFooter = footer == null ? "" : footer.getString();
		String w = parseWorld(tabHeader);
		if (w == null) {
			w = parseWorld(tabFooter);
		}
		if (w != null) {
			if (!w.equals(world)) {
				worldSince = System.currentTimeMillis();
			}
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

	/** Right after a world switch the tab list is still being filled: not a picture of who is online yet. */
	public static boolean settled(long now) {
		return world != null && now - worldSince >= 2_000;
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
