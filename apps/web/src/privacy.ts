import { settingsText } from "./i18n/messages/settings.ts";
import { region } from "./i18n/locale.ts";
// Réglages › Confidentialité: how a device and an address are said, apart from the page so
// that they are easy to test.
import type { PairedDevice, RemoteAddress } from "@moonagentic/protocol";
import { seenAgo } from "./remote.ts";

/** A phone or a tablet by its name, as the list draws it; anything else is a computer. */
export const isHandheld = (name: string) =>
  /iPhone|iPad|Android|Téléphone|Tablet|Phone/i.test(name);

/** What an address is, said shortly, and how safe it is to use. */
export function addressLine(address: RemoteAddress): {
  title: string;
  tone: "ok" | "warn" | "err";
  pill: string;
} {
  if (address.public) return { title: "Tailscale Funnel", tone: "err", pill: "Public" };
  if (address.kind === "tailscale-https" || address.kind === "tailscale") {
    return { title: "Tailscale", tone: "ok", pill: settingsText("encrypted") };
  }
  return { title: settingsText("localNetwork"), tone: "warn", pill: settingsText("notEncrypted") };
}

/** The day a device was paired, then when it was last seen. */
export function deviceLine(device: PairedDevice, now: number): string {
  const day = new Date(device.createdAt).toLocaleDateString(region(), {
    day: "numeric",
    month: "long",
  });
  return settingsText(
    "paired4",
    day,
    device.lastSeen ? settingsText("seenSuffix", seenAgo(device.lastSeen, now)) : "",
  );
}

/** The icon a device is drawn with: a tablet, a phone, else a computer. */
export function deviceIcon(name: string): "tablet" | "phone" | "laptop" {
  if (/iPad|Tablet/i.test(name)) return "tablet";
  return isHandheld(name) ? "phone" : "laptop";
}
