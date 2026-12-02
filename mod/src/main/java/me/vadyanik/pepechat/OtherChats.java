package me.vadyanik.pepechat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.ComponentSerialization;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.chat.Style;
import net.minecraft.network.chat.TextColor;
import net.minecraft.resources.RegistryOps;

/**
 * Shows the local chat of other worlds the player picked, the way the server shows the global
 * chat: "[Мир: Фермы] [PC] Nick: text". The choice is stored on the site; none by default.
 */
final class OtherChats {
	private OtherChats() {
	}

	/** Uploader thread: builds the chat line; it's added on the game thread. */
	static void show(Minecraft mc, RegistryOps<JsonElement> ops, String world, String text, String json) {
		Component body = null;
		if (json != null) {
			try {
				body = ComponentSerialization.CODEC.parse(ops, JsonParser.parseString(json)).result().orElse(null);
			} catch (Throwable ignored) {
			}
		}
		if (body == null) {
			body = Component.literal(text);
		}
		MutableComponent pc = Component.literal("[PC]").withStyle(Style.EMPTY
				.applyFormat(ChatFormatting.LIGHT_PURPLE)
				.withHoverEvent(new HoverEvent.ShowText(Component.literal(
						"Сообщение из локального чата другого мира.\nЕго показывает мод PepeChat, сервер его тебе не присылал.\nВыбрать миры: /pepechat pc"))));
		Component line = Component.empty()
				.append(Component.literal("[Мир: " + world + "] ").withStyle(Style.EMPTY.withColor(TextColor.fromRgb(0x3B82F6))))
				.append(pc)
				.append(Component.literal(" "))
				.append(body);
		mc.execute(() -> {
			if (PepeChat.active()) {
				mc.gui.hud.getChat().addClientSystemMessage(line);
			}
		});
	}

	/** The clickable world list printed by /pepechat pc. */
	static Component menu(JsonObject res) {
		MutableComponent out = Component.empty()
				.append(Component.literal("[PepeChat] ").withStyle(ChatFormatting.GOLD))
				.append(Component.literal("Чаты других миров — нажми на мир, чтобы включить или выключить:\n").withStyle(ChatFormatting.GRAY));
		String current = res.has("current") && !res.get("current").isJsonNull() ? res.get("current").getAsString() : null;
		int on = 0;
		for (JsonElement el : res.getAsJsonArray("worlds")) {
			JsonObject w = el.getAsJsonObject();
			String name = w.get("name").getAsString();
			String label = w.get("label").getAsString();
			boolean sel = w.get("on").getAsBoolean();
			if (sel) {
				on++;
			}
			String tip = name + (sel ? "\nВключён — нажми, чтобы выключить" : "\nВыключен — нажми, чтобы включить")
					+ (name.equals(current) ? "\nТы сейчас здесь: этот чат ты и так видишь" : "");
			out.append(button((sel ? "✔ " : "   ") + label, sel ? ChatFormatting.GREEN : ChatFormatting.DARK_GRAY,
					"/pepechat pc toggle " + name, tip)).append(Component.literal(" "));
		}
		out.append(Component.literal("  "))
				.append(button("Все", ChatFormatting.AQUA, "/pepechat pc all", "Включить все миры"))
				.append(Component.literal(" "))
				.append(button("Никакие", ChatFormatting.AQUA, "/pepechat pc none", "Выключить все миры"));
		if (on == 0) {
			out.append(Component.literal("\nСейчас ничего не выбрано. Выбрать можно и на сайте, в настройках.").withStyle(ChatFormatting.DARK_GRAY));
		}
		return out;
	}

	private static MutableComponent button(String text, ChatFormatting color, String command, String tip) {
		return Component.literal("[" + text + "]").withStyle(Style.EMPTY
				.applyFormat(color)
				.withClickEvent(new ClickEvent.RunCommand(command))
				.withHoverEvent(new HoverEvent.ShowText(Component.literal(tip))));
	}
}
