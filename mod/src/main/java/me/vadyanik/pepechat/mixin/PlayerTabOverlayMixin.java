package me.vadyanik.pepechat.mixin;

import me.vadyanik.pepechat.TabFooter;
import net.minecraft.client.gui.components.PlayerTabOverlay;
import net.minecraft.network.chat.Component;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyVariable;

@Mixin(PlayerTabOverlay.class)
public abstract class PlayerTabOverlayMixin {
	@ModifyVariable(method = "setFooter", at = @At("HEAD"), argsOnly = true)
	private Component pepechat$footer(Component footer) {
		return TabFooter.decorate(footer);
	}
}
