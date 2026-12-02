package me.vadyanik.pepechat;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.chat.Style;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * The update reminder, shown once per server join. The more times the player
 * ignores it, the further it slides through the five stages of grief. The
 * counter lives in config/pepechat.json and starts over with every new release.
 */
final class Nag {
	private static final Path FILE = FabricLoader.getInstance().getConfigDir().resolve("pepechat.json");

	private static final String[][] STAGES = {
			{"Вышла новая версия PepeChat %s!", "§e"},
			{"Второй раз говорю: вышла новая версия %s.", "§e"},
			{"Третий раз. Версия %s всё ещё ждёт тебя.", "§e"},
			// отрицание
			{"Может, ты просто не заметил? Вышла версия %s. Ну вдруг.", "§7"},
			{"Нет-нет, я уверен, ты просто был занят. Версия %s. Скачаешь же, да?", "§7"},
			// гнев
			{"ЭЙ. ВЕРСИЯ %s. СКАЧАЙ. Я НЕ ШУЧУ.", "§c"},
			{"Это уже седьмой раз. СЕДЬМОЙ. Ты делаешь это специально?! Версия %s!!!", "§c"},
			{"Я ВИЖУ, ЧТО ТЫ ЗАШЁЛ НА СЕРВЕР. Я ВСЁ ВИЖУ. %s. СКАЧАЙ.", "§4"},
			// торг
			{"Давай договоримся: ты качаешь %s, а я больше никогда тебе не пишу. Честно-честно.", "§6"},
			{"Слушай, а если я скажу, что в версии %s есть секретный бонус? Нет его. Но скачай.", "§6"},
			{"Ладно, последнее предложение: 100%% скидка на версию %s. Она и так бесплатная, но всё же.", "§6"},
			// депрессия
			{"...вышла %s. Хотя кому я это говорю. Меня никто не слушает.", "§8"},
			{"Я просто мод. Маленький невидимый мод. Я просто хотел обновиться до %s.", "§8"},
			{"Иногда я думаю: а зачем я вообще существую, если меня не обновляют. %s...", "§8"},
			// принятие
			{"Хорошо. Я принимаю, что ты никогда не обновишься. Но ссылка на %s тут, если что.", "§a"},
	};

	private Nag() {
	}

	/** Shows the next reminder for this release and bumps the counter. */
	static void show(Minecraft mc, String latest) {
		JsonObject state = load();
		String seenFor = state.has("nagVersion") ? state.get("nagVersion").getAsString() : "";
		int count = latest.equals(seenFor) && state.has("nagCount") ? state.get("nagCount").getAsInt() : 0;
		count++;
		state.addProperty("nagVersion", latest);
		state.addProperty("nagCount", count);
		save(state);

		String text;
		String color;
		if (count <= STAGES.length) {
			text = String.format(STAGES[count - 1][0], latest);
			color = STAGES[count - 1][1];
		} else {
			// past acceptance: zen mode
			text = String.format("Напоминание №%d. Я спокоен. Я дзен. Версия %s ждёт тебя столько, сколько нужно.", count, latest);
			color = "§b";
		}
		String url = PepeChat.SITE + "/#download";
		MutableComponent link = Component.literal("[Скачать]").withStyle(Style.EMPTY
				.withColor(ChatFormatting.GREEN)
				.withUnderlined(true)
				.withClickEvent(new ClickEvent.OpenUrl(URI.create(url)))
				.withHoverEvent(new HoverEvent.ShowText(Component.literal(url))));
		Component msg = Component.empty()
				.append(Component.literal("[PepeChat] ").withStyle(ChatFormatting.GOLD))
				.append(Component.literal(color + text + " §r"))
				.append(link)
				.append(Component.literal(" §8(у тебя " + PepeChat.VERSION + ")"));
		mc.gui.hud.getChat().addClientSystemMessage(msg);
	}

	private static JsonObject load() {
		try {
			return JsonParser.parseString(Files.readString(FILE, StandardCharsets.UTF_8)).getAsJsonObject();
		} catch (Exception e) {
			return new JsonObject();
		}
	}

	private static void save(JsonObject o) {
		try {
			Files.writeString(FILE, o.toString(), StandardCharsets.UTF_8);
		} catch (Exception e) {
			PepeChat.LOG.debug("cannot save pepechat.json", e);
		}
	}
}
