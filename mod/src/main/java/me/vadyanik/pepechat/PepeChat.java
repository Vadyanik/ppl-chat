package me.vadyanik.pepechat;

import net.fabricmc.api.ClientModInitializer;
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
			active = isPepeland(handler.getServerData());
			if (active) {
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
