package me.vadyanik.pepechat;

import com.google.gson.JsonObject;
import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.chat.Style;

import java.net.URI;

/**
 * The update reminder, shown once per server join. The more times the player
 * ignores it, the further it slides through the five stages of grief. The
 * counter lives in config/pepechat.json and starts over with every new release.
 */
final class Nag {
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
			{"...вышла %s. Хотя кому я это говорю. Меня никто не слушает.", "§9"},
			{"Я просто мод. Маленький невидимый мод. Я просто хотел обновиться до %s.", "§9"},
			{"Иногда я думаю: а зачем я вообще существую, если меня не обновляют. %s...", "§9"},
			// принятие
			{"Хорошо. Я принимаю, что ты никогда не обновишься. Но ссылка на %s тут, если что.", "§a"},
	};

	private Nag() {
	}

	/** Shows the next reminder for this release and bumps the counter. */
	static void show(Minecraft mc, String latest, String changelog) {
		JsonObject state = Settings.load();
		String seenFor = state.has("nagVersion") ? state.get("nagVersion").getAsString() : "";
		int count = latest.equals(seenFor) && state.has("nagCount") ? state.get("nagCount").getAsInt() : 0;
		count++;
		state.addProperty("nagVersion", latest);
		state.addProperty("nagCount", count);
		Settings.save(state);

		String text;
		String color;
		if (count <= STAGES.length) {
			text = STAGES[count - 1][0].replace("%%", "%");
			color = STAGES[count - 1][1];
		} else {
			// past acceptance: zen mode
			text = "Напоминание №" + count + ". Я спокоен. Я дзен. Версия %s ждёт тебя столько, сколько нужно.";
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
				.append(withVersionHover(color, text, latest, changelog))
				.append(Component.literal(" §r"))
				.append(link)
				.append(Component.literal(" §7(у тебя " + PepeChat.VERSION + ")"));
		mc.gui.hud.getChat().addClientSystemMessage(msg);
	}

	/** The reminder text with the version number underlined; hovering it shows what changed. */
	private static MutableComponent withVersionHover(String color, String template, String latest, String changelog) {
		int i = template.indexOf("%s");
		MutableComponent out = Component.empty();
		if (i < 0) {
			return out.append(Component.literal(color + template));
		}
		Component tip = changelog == null || changelog.isBlank()
				? Component.literal("Список изменений на сайте и на GitHub").withStyle(ChatFormatting.GRAY)
				: Component.empty()
						.append(Component.literal("Что нового\n").withStyle(ChatFormatting.YELLOW))
						.append(Component.literal(changelog).withStyle(ChatFormatting.WHITE));
		ChatFormatting fmt = ChatFormatting.getByCode(color.charAt(1));
		Style base = fmt == null ? Style.EMPTY : Style.EMPTY.applyFormat(fmt);
		MutableComponent ver = Component.literal(latest).withStyle(base
				.withUnderlined(true)
				.withHoverEvent(new HoverEvent.ShowText(tip)));
		return out.append(Component.literal(template.substring(0, i)).withStyle(base))
				.append(ver)
				.append(Component.literal(template.substring(i + 2)).withStyle(base));
	}

}
