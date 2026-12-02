package me.vadyanik.pepechat;

import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.Style;

import java.net.URI;

/** Every 100th join the site asks players who never logged in there to do it. */
final class LoginHint {
	private LoginHint() {
	}

	static void show(Minecraft mc, int joins) {
		String url = PepeChat.SITE + "/#account";
		Component link = Component.literal("[Войти на сайте]").withStyle(Style.EMPTY
				.withColor(ChatFormatting.GREEN)
				.withUnderlined(true)
				.withClickEvent(new ClickEvent.OpenUrl(URI.create(url)))
				.withHoverEvent(new HoverEvent.ShowText(Component.literal(url))));
		Component msg = Component.empty()
				.append(Component.literal("[PepeChat] ").withStyle(ChatFormatting.GOLD))
				.append(Component.literal("Хей, ты зашёл на сервер с PepeChat уже " + joins + " раз! ").withStyle(ChatFormatting.YELLOW))
				.append(Component.literal("Может, войдёшь на сайте? Там твоя статистика: когда ты играешь, сколько пишешь в чат, "
						+ "твой PepeChat ID, а новые функции сначала появляются для тех, кто вошёл. "
						+ "Вход — одна команда в игре. ").withStyle(ChatFormatting.GRAY))
				.append(link);
		mc.gui.hud.getChat().addClientSystemMessage(msg);
	}
}
