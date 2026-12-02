package me.vadyanik.pepechat.mixin;

import me.vadyanik.pepechat.Capture;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.game.ClientboundDisguisedChatPacket;
import net.minecraft.network.protocol.game.ClientboundPlayerChatPacket;
import net.minecraft.network.protocol.game.ClientboundSystemChatPacket;
import net.minecraft.network.protocol.game.ClientboundTabListPacket;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Chat is captured right where the server's packets are handled, after the
 * handler has been moved to the client thread. Messages that other client
 * mods print themselves never pass through here, and neither do decorations
 * other mods add later in the chat HUD (timestamps, heads and so on).
 */
@Mixin(value = ClientPacketListener.class, priority = 500)
public abstract class ClientPacketListenerMixin {
	private static final String ENSURE = "Lnet/minecraft/network/protocol/PacketUtils;ensureRunningOnSameThread(Lnet/minecraft/network/protocol/Packet;Lnet/minecraft/network/PacketListener;Lnet/minecraft/network/PacketProcessor;)V";

	@Inject(method = "handleSystemChat", at = @At(value = "INVOKE", target = ENSURE, shift = At.Shift.AFTER))
	private void pepechat$system(ClientboundSystemChatPacket packet, CallbackInfo ci) {
		if (!packet.overlay()) {
			Capture.onMessage((ClientPacketListener) (Object) this, packet.content(), "system", null);
		}
	}

	@Inject(method = "handlePlayerChat", at = @At(value = "INVOKE", target = ENSURE, shift = At.Shift.AFTER))
	private void pepechat$player(ClientboundPlayerChatPacket packet, CallbackInfo ci) {
		try {
			Component body = packet.unsignedContent().orElseGet(() -> Component.literal(packet.body().content()));
			String type = packet.chatType().chatType().unwrapKey().map(k -> k.identifier().toString()).orElse("");
			Capture.onMessage((ClientPacketListener) (Object) this, packet.chatType().decorate(body), "player:" + type, packet.sender());
		} catch (Throwable ignored) {
		}
	}

	@Inject(method = "handleDisguisedChat", at = @At(value = "INVOKE", target = ENSURE, shift = At.Shift.AFTER))
	private void pepechat$disguised(ClientboundDisguisedChatPacket packet, CallbackInfo ci) {
		try {
			String type = packet.chatType().chatType().unwrapKey().map(k -> k.identifier().toString()).orElse("");
			Capture.onMessage((ClientPacketListener) (Object) this, packet.chatType().decorate(packet.message()), "player:" + type, null);
		} catch (Throwable ignored) {
		}
	}

	@Inject(method = "sendUnattendedCommand", at = @At("HEAD"), cancellable = true)
	private void pepechat$click(String command, net.minecraft.client.gui.screens.Screen screen, CallbackInfo ci) {
		if (me.vadyanik.pepechat.PepeChat.onClickCommand(command)) {
			ci.cancel();
		}
	}

	@Inject(method = "handleTabListCustomisation", at = @At(value = "INVOKE", target = ENSURE, shift = At.Shift.AFTER))
	private void pepechat$tab(ClientboundTabListPacket packet, CallbackInfo ci) {
		Capture.onTabList(packet.header(), packet.footer());
	}
}
