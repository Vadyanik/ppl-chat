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
				ClientCommands.literal("pepechat").then(ClientCommands.literal("pc")
						.executes(c -> feedCommand(c.getSource(), new com.google.gson.JsonObject()))
						.then(ClientCommands.literal("all").executes(c -> feedCommand(c.getSource(), action("all", null))))
						.then(ClientCommands.literal("none").executes(c -> feedCommand(c.getSource(), action("none", null))))
						.then(ClientCommands.literal("toggle").then(ClientCommands.argument("world", StringArgumentType.greedyString())
								.executes(c -> feedCommand(c.getSource(), action("toggle", StringArgumentType.getString(c, "world")))))))
				.then(ClientCommands.literal("login").then(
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

	private static com.google.gson.JsonObject action(String kind, String world) {
		com.google.gson.JsonObject o = new com.google.gson.JsonObject();
		if (world != null) {
			o.addProperty(kind, world);
		} else {
			o.addProperty(kind, true);
		}
		return o;
	}

	private static int feedCommand(net.fabricmc.fabric.api.client.command.v2.FabricClientCommandSource src, com.google.gson.JsonObject action) {
		return feedCommand(action, src::sendFeedback, src::sendError) ? 1 : 0;
	}

	private static boolean feedCommand(com.google.gson.JsonObject action, java.util.function.Consumer<Component> ok,
			java.util.function.Consumer<Component> err) {
		if (!active()) {
			err.accept(Component.literal("[PepeChat] Команда работает только на PepeLand."));
			return false;
		}
		uploader.feedWorlds(action, res -> Minecraft.getInstance().execute(() -> {
			if (res == null || !res.has("worlds")) {
				err.accept(Component.literal("[PepeChat] Сайт сейчас не отвечает, попробуй чуть позже."));
			} else {
				ok.accept(OtherChats.menu(res));
			}
		}));
		return true;
	}

	/**
	 * Clicking a chat button sends its command straight to the server, past client commands.
	 * Our own buttons are handled here instead, so they never reach PepeLand.
	 * @return true when the command was ours
	 */
	public static boolean onClickCommand(String command) {
		String c = command.startsWith("/") ? command.substring(1) : command;
		if (!c.equals("pepechat pc") && !c.startsWith("pepechat pc ")) {
			return false;
		}
		String rest = c.substring("pepechat pc".length()).trim();
		com.google.gson.JsonObject action;
		if (rest.isEmpty()) {
			action = new com.google.gson.JsonObject();
		} else if (rest.equals("all") || rest.equals("none")) {
			action = action(rest, null);
		} else if (rest.startsWith("toggle ")) {
			action = action("toggle", rest.substring(7).trim());
		} else {
			action = new com.google.gson.JsonObject();
		}
		var chat = Minecraft.getInstance().gui.hud.getChat();
		feedCommand(action, chat::addClientSystemMessage,
				m -> chat.addClientSystemMessage(m.copy().withStyle(ChatFormatting.RED)));
		return true;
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
