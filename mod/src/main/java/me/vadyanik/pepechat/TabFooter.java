package me.vadyanik.pepechat;

import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.chat.Style;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Adds the number of players with the mod after "Онлайн: 23/150" in the tab list footer. */
public final class TabFooter {
	private static final Pattern ONLINE = Pattern.compile("Онлайн:\\s*\\d+\\s*/\\s*\\d+");
	private static volatile int mods; // players with the mod in this world, from the site
	private static Component original; // the footer as the server sent it (game thread)

	private TabFooter() {
	}

	/** Called from the tab list mixin with the footer the server sent. */
	public static Component decorate(Component footer) {
		original = footer;
		int n = mods;
		if (footer == null || n <= 0 || !PepeChat.active()) {
			return footer;
		}
		try {
			record Seg(String text, Style style) {
			}
			List<Seg> segs = new ArrayList<>();
			StringBuilder all = new StringBuilder();
			footer.visit((style, text) -> {
				segs.add(new Seg(text, style));
				all.append(text);
				return Optional.empty();
			}, Style.EMPTY);
			Matcher m = ONLINE.matcher(all);
			if (!m.find()) {
				return footer;
			}
			int at = m.end();
			MutableComponent out = Component.empty();
			int pos = 0;
			boolean done = false;
			for (Seg s : segs) {
				int end = pos + s.text().length();
				if (!done && at >= pos && at <= end) {
					int cut = at - pos;
					if (cut > 0) {
						out.append(Component.literal(s.text().substring(0, cut)).withStyle(s.style()));
					}
					out.append(Component.literal(" (" + n + ")").withStyle(ChatFormatting.GREEN));
					if (cut < s.text().length()) {
						out.append(Component.literal(s.text().substring(cut)).withStyle(s.style()));
					}
					done = true;
				} else {
					out.append(Component.literal(s.text()).withStyle(s.style()));
				}
				pos = end;
			}
			return out;
		} catch (Throwable t) {
			return footer;
		}
	}

	/** Uploader thread: the site sent a new count; redraw the footer if it changed. */
	static void setMods(int n) {
		if (n == mods) {
			return;
		}
		mods = n;
		Minecraft mc = Minecraft.getInstance();
		mc.execute(() -> {
			if (original != null) {
				mc.gui.hud.getTabList().setFooter(original);
			}
		});
	}

	static void reset() {
		mods = 0;
		original = null;
	}
}
