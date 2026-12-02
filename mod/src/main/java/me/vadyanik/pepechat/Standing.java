package me.vadyanik.pepechat;

import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;

/** Tells the player that the site stopped trusting what their mod sends. */
final class Standing {
	static final String DISCORD = "vadyanik";

	private Standing() {
	}

	static void show(Minecraft mc, String standing) {
		Component head = Component.literal("[PepeChat] ").withStyle(ChatFormatting.GOLD);
		Component body;
		if ("blocked".equals(standing)) {
			body = Component.literal("Ты заблокирован в моде PepeChat. ").withStyle(ChatFormatting.RED)
					.append(Component.literal("Сообщения, которые присылал твой мод, слишком часто не совпадали с тем, что видели другие игроки, "
							+ "поэтому сайт больше их не принимает. Если это ошибка — напиши в Discord: ").withStyle(ChatFormatting.GRAY))
					.append(Component.literal(DISCORD).withStyle(ChatFormatting.AQUA));
		} else {
			body = Component.literal("Твоё доверие очень низкое. ").withStyle(ChatFormatting.YELLOW)
					.append(Component.literal("Чат, который присылает твой мод, отличается от того, что видят другие игроки. "
							+ "Скорее всего, у тебя стоит мод, который меняет чат, — или кто-то специально пытается обмануть сайт. "
							+ "Напиши, пожалуйста, в Discord: ").withStyle(ChatFormatting.GRAY))
					.append(Component.literal(DISCORD).withStyle(ChatFormatting.AQUA))
					.append(Component.literal(". Если так продолжится, мод будет заблокирован.").withStyle(ChatFormatting.GRAY));
		}
		mc.gui.hud.getChat().addClientSystemMessage(Component.empty().append(head).append(body));
	}
}
