package me.vadyanik.pepechat;

import com.mojang.brigadier.arguments.StringArgumentType;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandRegistrationCallback;
import net.fabricmc.fabric.api.client.command.v2.ClientCommands;
import net.minecraft.ChatFormatting;
import net.minecraft.network.chat.Component;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ServerData;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Locale;

public final class PepeChat implements ClientModInitializer {
	public static final Logger LOG = LoggerFactory.getLogger("pepechat");
	public static final String SITE = System.getProperty("pepechat.site", "https://pepechat.vadyanik.me");
	public static String VERSION = "0";

	private static volatile boolean active;
	private static Uploader uploader;

	@Override
	public void onInitializeClient() {
		VERSION = FabricLoader.getInstance().getModContainer("pepechat")
				.map(c -> c.getMetadata().getVersion().getFriendlyString()).orElse("0");
		uploader = new Uploader();

		ClientPlayConnectionEvents.JOIN.register((handler, sender, client) -> {
			Capture.reset();
			boolean wasActive = active;
			active = isPepeland(handler.getServerData());
			// Moving between PepeLand worlds can re-run JOIN without a DISCONNECT:
			// keep the session (and don't repeat the update reminder) in that case.
			if (active && !wasActive) {
				uploader.start();
			}
		});
		ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> {
			if (active) {
				active = false;
				uploader.stop();
			}
			Capture.reset();
		});
		// /pepechat login <code>: links this Minecraft account to a browser on the site.
		ClientCommandRegistrationCallback.EVENT.register((dispatcher, ctx) -> dispatcher.register(
				ClientCommands.literal("pepechat").then(ClientCommands.literal("login").then(
						ClientCommands.argument("code", StringArgumentType.word()).executes(c -> {
							String code = StringArgumentType.getString(c, "code");
							var src = c.getSource();
							if (!active()) {
								src.sendError(Component.literal("[PepeChat] Команда работает только на PepeLand."));
								return 0;
							}
							src.sendFeedback(Component.literal("[PepeChat] Проверяю код...").withStyle(ChatFormatting.GRAY));
							uploader.link(code, ok -> Minecraft.getInstance().execute(() -> {
								if (ok) {
									src.sendFeedback(Component.literal("[PepeChat] Готово! Аккаунт привязан к сайту.").withStyle(ChatFormatting.GREEN));
								} else {
									src.sendError(Component.literal("[PepeChat] Код не подошёл: проверь его и ник на сайте (код живёт 5 минут)."));
								}
							}));
							return 1;
						})))));

		ClientTickEvents.END_CLIENT_TICK.register(client -> {
			if (active) {
				uploader.tick(client);
			}
		});
	}

	private static boolean isPepeland(ServerData data) {
		if (Boolean.getBoolean("pepechat.anyServer")) {
			return true;
		}
		if (data == null || data.ip == null) {
			return false;
		}
		String ip = data.ip.toLowerCase(Locale.ROOT);
		return ip.contains("pepeland") || ip.contains("p-l.cc");
	}

	public static boolean active() {
		return active && Minecraft.getInstance().getConnection() != null;
	}

	public static Uploader uploader() {
		return uploader;
	}
}
