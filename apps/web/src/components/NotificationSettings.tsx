// Réglages › Notifications: this device's own switches, then where each kind of notice goes,
// the quiet hours of the night and the summary of the day, kept by the server for every device.
// Every value is real and takes effect at once.
import {
  NOTICE_KINDS,
  type NoticeChannel,
  type NoticeKind,
  type NotificationSettings as Settings,
} from "@moonagentic/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { connection } from "../connection.ts";
import {
  disableNotifications,
  enableNotifications,
  notificationPermission,
  notificationSupport,
  notificationsOn,
  requestNotice,
} from "../notifications.ts";
import { disablePush, enablePush, pushOn, pushReached, pushSupport } from "../push.ts";
import type { PushSupport } from "../push-device.ts";
import { ChoiceRow } from "../v2/ChoiceRow.tsx";
import { PrefPage, PrefRow, PrefSection } from "../v2/Pref.tsx";
import { Toggle } from "./Settings.tsx";
import "../v2/notification-settings.css";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Each kind of notice as the user reads it, with what sets it off. */
export const KIND_TEXT: Record<NoticeKind, { title: string; text: string }> = {
  waiting: { title: "Attend ta réponse", text: "Un agent a une question ou attend ton feu vert" },
  prReady: { title: "PR prête à fusionner", text: "Tout est vert, il ne manque que ton clic" },
  failed: { title: "Fil en échec", text: "Un agent est tombé sur un os" },
  finished: { title: "Fil terminé", text: "Un agent a fini ce que tu lui as demandé" },
  bots: { title: "Bots", text: "Quand un bot a quelque chose à te dire" },
  update: { title: "Mise à jour", text: "Une nouvelle version de MoonAgentic est prête" },
};

/** Where a notice goes, as the menus name it. */
export const CHANNEL_LABEL: Record<NoticeChannel, string> = {
  both: "Ordinateur et téléphone",
  computer: "Ordinateur",
  phone: "Téléphone",
  app: "Dans l'app seulement",
};
const CHANNELS = Object.keys(CHANNEL_LABEL) as NoticeChannel[];

/** The hours of the day, each hour sharp, for the menus of time. */
const HOURS = Array.from({ length: 24 }, (_, h) => {
  const value = `${String(h).padStart(2, "0")}:00`;
  return { value, label: value };
});
/** A time kept that is not an hour sharp still shows in its menu. */
const hoursWith = (time: string) =>
  HOURS.some((h) => h.value === time)
    ? HOURS
    : [...HOURS, { value: time, label: time }].sort((a, b) => a.value.localeCompare(b.value));

/** This device's time zone, said with each change: the server reads the clock in it. */
function deviceZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** A time of the day in a pastille menu. */
function TimeSelect(props: { title: string; value: string; onPick: (time: string) => void }) {
  return (
    <ChoiceRow
      title={props.title}
      value={props.value}
      shown={props.value}
      choices={hoursWith(props.value)}
      pill={{}}
      onPick={props.onPick}
    />
  );
}

export function NotificationSettings() {
  const serverSettings = useSyncExternalStore(
    connection.subscribe,
    () => connection.getState().notifications,
  );
  // Keep latest locally sent settings until the server replies so rapid edits never overwrite each other.
  const latest = useRef(serverSettings);
  const [optimistic, setOptimistic] = useState<Settings | null>(null);
  useEffect(() => {
    latest.current = serverSettings;
    setOptimistic(null);
  }, [serverSettings]);
  const settings = optimistic ?? serverSettings;
  const save = (change: Partial<Settings>) => {
    const timeZone = deviceZone();
    const next: Settings = {
      ...latest.current,
      ...change,
      ...(timeZone ? { timeZone } : {}),
    };
    latest.current = next;
    setOptimistic(next);
    connection.send({ type: "notifications.set", settings: next });
  };
  const { channels, quiet, digest, timeZone } = settings;
  const setChannel = (kind: NoticeKind, channel: NoticeChannel) =>
    save({ channels: { ...latest.current.channels, [kind]: channel } });
  // The menu over the list says the channel they share, when they all share one.
  const shared = NOTICE_KINDS.every((k) => channels[k] === channels[NOTICE_KINDS[0]])
    ? channels[NOTICE_KINDS[0]]
    : undefined;
  const quietSame = quiet.from === quiet.to;
  return (
    <div className="nfp">
      <PrefPage text="Ce qui mérite de te déranger, et où.">
        <PrefSection title="Cet appareil">
          <NotificationsRow />
        </PrefSection>
        <PrefSection
          title="Types de notifications"
          text="Choisis où chacune vient te trouver."
          action={
            <ChoiceRow
              title="Tout mettre sur"
              value={shared ?? ""}
              shown={shared ? CHANNEL_LABEL[shared] : "Tout régler"}
              choices={CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
              pill={{ muted: true }}
              onPick={(c) =>
                save({
                  channels: Object.fromEntries(
                    NOTICE_KINDS.map((k) => [k, c as NoticeChannel]),
                  ) as Settings["channels"],
                })
              }
            />
          }
        >
          {NOTICE_KINDS.map((kind) => (
            <PrefRow
              key={kind}
              className="wrap"
              title={KIND_TEXT[kind].title}
              text={KIND_TEXT[kind].text}
            >
              <ChoiceRow
                title={KIND_TEXT[kind].title}
                value={channels[kind]}
                shown={CHANNEL_LABEL[channels[kind]]}
                choices={CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
                pill={{}}
                onPick={(c) => setChannel(kind, c as NoticeChannel)}
              />
            </PrefRow>
          ))}
        </PrefSection>
        <PrefSection title="Heures calmes">
          <PrefRow
            title="Rien sur le téléphone la nuit"
            text="On les garde jusqu'au matin, et on t'envoie seulement celles qui comptent encore"
          >
            <Toggle
              label="Rien sur le téléphone la nuit"
              on={quiet.on}
              onChange={(on) => save({ quiet: { ...latest.current.quiet, on } })}
            />
          </PrefRow>
          {quiet.on && (
            <PrefRow
              className="wrap"
              title="Horaires"
              text={quietSame ? "Choisis deux heures différentes" : `Fuseau ${timeZone}`}
            >
              <TimeSelect
                title="Début des heures calmes"
                value={quiet.from}
                onPick={(from) => save({ quiet: { ...latest.current.quiet, from } })}
              />
              <span className="then">à</span>
              <TimeSelect
                title="Fin des heures calmes"
                value={quiet.to}
                onPick={(to) => save({ quiet: { ...latest.current.quiet, to } })}
              />
            </PrefRow>
          )}
        </PrefSection>
        <PrefSection title="Résumé du jour">
          <PrefRow
            title="Résumé sur le téléphone"
            text="Ce qui t'attend, les PR prêtes et ce qui a raté, en un seul message"
          >
            <Toggle
              label="Résumé du jour sur le téléphone"
              on={digest.on}
              onChange={(on) => save({ digest: { ...latest.current.digest, on } })}
            />
          </PrefRow>
          {digest.on && (
            <PrefRow title="Envoyé à" text={`Fuseau ${timeZone}`}>
              <TimeSelect
                title="Heure du résumé"
                value={digest.at}
                onPick={(at) => save({ digest: { ...latest.current.digest, at } })}
              />
            </PrefRow>
          )}
        </PrefSection>
      </PrefPage>
    </div>
  );
}

/**
 * Web Push for this device: the same notices, even with MoonAgentic closed. Shown as the
 * server sees it: on only when it really reaches this browser.
 */
function PushRow() {
  const support = pushSupport();
  // The desktop app goes on beside the clock when its window is closed: nothing to set.
  if (support === "desktop") return null;
  return <BrowserPushRow support={support} />;
}

function BrowserPushRow({ support }: { support: Exclude<PushSupport, "desktop"> }) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(pushOn());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!pushOn()) return;
    let live = true;
    pushReached().then(
      (reached) => {
        if (!live) return;
        setOn(reached);
        setBusy(false);
        if (!reached) setError("Ce navigateur n'est plus abonné");
      },
      (e: unknown) => {
        if (!live) return;
        setBusy(false);
        setError(reason(e));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const text =
    support === "unsupported" ? "Ouvre MoonAgentic depuis l'écran d'accueil" : (error ?? undefined);
  return (
    <PrefRow title="Même quand l'app est fermée" text={text}>
      <Toggle
        label="Recevoir quand l'app est fermée"
        on={on}
        disabled={support !== "ok" || busy}
        onChange={(next) => {
          setBusy(true);
          setError(null);
          (next ? enablePush() : disablePush()).then(
            () => {
              setOn(next);
              setBusy(false);
            },
            (e: unknown) => {
              setBusy(false);
              setError(reason(e));
            },
          );
        }}
      />
    </PrefRow>
  );
}

/** Browser notifications for this device: what is shown is what the browser really allows. */
function NotificationsRow() {
  const support = notificationSupport();
  const [on, setOn] = useState(notificationsOn);
  const [permission, setPermission] = useState(notificationPermission);
  const [tried, setTried] = useState<Awaited<ReturnType<typeof requestNotice>> | "testing" | null>(
    null,
  );
  const feedback = {
    unsupported:
      "Notifications indisponibles sur ce système. Vérifie les réglages de notification de l’ordinateur.",
    requested: "Demande transmise au système. Affichage non confirmé.",
    shown: "Le système a confirmé l’affichage de la notification.",
    failed: "Échec de l’essai. Vérifie les autorisations de notification sur cet appareil.",
    testing: "Essai en cours…",
    sent: "Notification envoyée.",
  };
  const text =
    support === "insecure"
      ? "HTTPS requis à cette adresse"
      : support === "unsupported"
        ? "Ajoute d'abord MoonAgentic à l'écran d'accueil"
        : permission === "denied"
          ? "Bloquées par le navigateur pour ce site"
          : undefined;
  return (
    <>
      <PrefRow title="Notifications" text={tried && on ? feedback[tried] : text}>
        {on && (
          <button
            className="mini press"
            disabled={tried === "testing"}
            onClick={() => {
              setTried("testing");
              void requestNotice({
                tag: "essai",
                threadId: "",
                title: "MoonAgentic",
                body: "Les notifications marchent sur cet appareil.",
                kind: "update",
              }).then((result) =>
                setTried((current) => (current === "testing" ? result : current)),
              );
            }}
          >
            {tried === "sent" ? "Envoyée" : tried && tried !== "testing" ? "Réessayer" : "Essayer"}
          </button>
        )}
        <Toggle
          label="Notifications"
          on={on}
          disabled={support !== "ok" || tried === "testing"}
          onChange={(next) => {
            setTried(null);
            if (!next) {
              disableNotifications();
              setOn(false);
              // None at all: those sent while the app is closed stop too.
              if (pushOn()) void disablePush().catch(() => undefined);
              return;
            }
            void enableNotifications().then((answer) => {
              setPermission(answer);
              setOn(answer === "granted");
            });
          }}
        />
      </PrefRow>
      {on && support === "ok" && <PushRow />}
    </>
  );
}
