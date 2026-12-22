import { getRepository } from "../db";
import type { ChatTarget } from "./targets";

/**
 * Per-target chat settings, kept in the hub's existing app_settings table. The bot ships switched OFF for
 * every target: deploying the code changes nothing until someone turns a target on.
 */
const enabledKey = (target: ChatTarget) => `chat_enabled:${target}`;

export async function isChatEnabled(target: ChatTarget): Promise<boolean> {
  return (await getRepository().getAppSetting(enabledKey(target))) === "on";
}

export async function setChatEnabled(target: ChatTarget, enabled: boolean): Promise<boolean> {
  await getRepository().setAppSetting(enabledKey(target), enabled ? "on" : "off");
  return enabled;
}
