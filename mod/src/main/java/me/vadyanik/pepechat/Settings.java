package me.vadyanik.pepechat;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.fabricmc.loader.api.FabricLoader;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** config/pepechat.json: player settings and small bits of state. */
final class Settings {
	private static final Path FILE = FabricLoader.getInstance().getConfigDir().resolve("pepechat.json");

	private Settings() {
	}

	static synchronized JsonObject load() {
		try {
			return JsonParser.parseString(Files.readString(FILE, StandardCharsets.UTF_8)).getAsJsonObject();
		} catch (Exception e) {
			return new JsonObject();
		}
	}

	static synchronized void save(JsonObject o) {
		try {
			Files.writeString(FILE, o.toString(), StandardCharsets.UTF_8);
		} catch (Exception e) {
			PepeChat.LOG.debug("cannot save pepechat.json", e);
		}
	}

	static boolean getBool(String key, boolean def) {
		JsonObject o = load();
		return o.has(key) ? o.get(key).getAsBoolean() : def;
	}

	static void setBool(String key, boolean value) {
		JsonObject o = load();
		o.addProperty(key, value);
		save(o);
	}
}
