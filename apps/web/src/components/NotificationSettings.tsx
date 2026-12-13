import { clockLabel } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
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
  waiting: {
    get title() {
      return tr("awaitingYou");
    },
    get text() {
      return tr("needsApproval");
    },
  },
  prReady: {
    get title() {
      return tr("readyPr");
    },
    get text() {
      return tr("allGreen");
    },
  },
  failed: {
    get title() {
      return tr("threadFailed");
    },
    get text() {
      return tr("stuckAgent");
    },
  },
  finished: {
    get title() {
      return tr("threadFinished");
    },
    get text() {
      return tr("doneAgent");
    },
  },
  bots: {
    get title() {
      return tr("bots");
    },
    get text() {
      return tr("waitingBot");
    },
  },
  update: {
    get title() {
      return tr("update");
    },
    get text() {
      return tr("versionReady");
    },
  },
};

/** Where a notice goes, as the menus name it. */
export const CHANNEL_LABEL: Record<NoticeChannel, string> = {
  get both() {
    return tr("computerPhone");
  },
  get computer() {
    return tr("computer");
  },
  get phone() {
    return tr("phone");
  },
  get app() {
    return tr("inApp");
  },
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
      shown={clockLabel(props.value)}
      choices={hoursWith(props.value).map(({ value }) => ({ value, label: clockLabel(value) }))}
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
      <PrefPage text={tr("notifyHint")}>
        <PrefSection title={tr("thisDevice")}>
          <NotificationsRow />
        </PrefSection>
        <PrefSection
          title={tr("notificationTypes")}
          text={tr("whereTo")}
          action={
            <ChoiceRow
              title={tr("setAllTo")}
              value={shared ?? ""}
              shown={shared ? CHANNEL_LABEL[shared] : tr("setAll")}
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
        <PrefSection title={tr("privacy")}>
          <PrefRow title={tr("hideNoticeContent")} text={tr("hideNoticeHint")}>
            <Toggle
              label={tr("hideNoticeContent")}
              on={!!settings.hideContent}
              onChange={(on) => save({ hideContent: on })}
            />
          </PrefRow>
        </PrefSection>
        <PrefSection title={tr("quietHours")}>
          <PrefRow title={tr("quietPhone")} text={tr("quietHint")}>
            <Toggle
              label={tr("quietPhone")}
              on={quiet.on}
              onChange={(on) => save({ quiet: { ...latest.current.quiet, on } })}
            />
          </PrefRow>
          {quiet.on && (
            <PrefRow
              className="wrap"
              title={tr("schedule")}
              text={quietSame ? tr("differentTimes") : tr("zone", timeZone)}
            >
              <TimeSelect
                title={tr("quietStart")}
                value={quiet.from}
                onPick={(from) => save({ quiet: { ...latest.current.quiet, from } })}
              />
              <span className="then">{tr("to")}</span>
              <TimeSelect
                title={tr("quietEnd")}
                value={quiet.to}
                onPick={(to) => save({ quiet: { ...latest.current.quiet, to } })}
              />
            </PrefRow>
          )}
        </PrefSection>
        <PrefSection title={tr("dailySummary")}>
          <PrefRow title={tr("phoneSummary")} text={tr("summaryHint")}>
            <Toggle
              label={tr("dailyOnPhone")}
              on={digest.on}
              onChange={(on) => save({ digest: { ...latest.current.digest, on } })}
            />
          </PrefRow>
          {digest.on && (
            <PrefRow title={tr("sentTo")} text={tr("zone", timeZone)}>
              <TimeSelect
                title={tr("summaryTime")}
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
        if (!reached) setError(tr("unsubscribed"));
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
  const text = support === "unsupported" ? tr("fromHome") : (error ?? undefined);
  return (
    <PrefRow title={tr("evenClosed")} text={text}>
      <Toggle
        label={tr("notifyClosed")}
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
    unsupported: tr("unavailable"),
    requested: tr("requestSent"),
    shown: tr("noticeShown"),
    failed: tr("testFailed"),
    testing: tr("testing"),
    sent: tr("noticeSent"),
  };
  const text =
    support === "insecure"
      ? tr("httpsOnly")
      : support === "unsupported"
        ? tr("addToHome")
        : permission === "denied"
          ? tr("blockedByBrowser")
          : undefined;
  return (
    <>
      <PrefRow title={tr("notifications")} text={tried && on ? feedback[tried] : text}>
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
                body: tr("working"),
                kind: "update",
              }).then((result) =>
                setTried((current) => (current === "testing" ? result : current)),
              );
            }}
          >
            {tried === "sent" ? tr("sent") : tried && tried !== "testing" ? tr("retry") : tr("try")}
          </button>
        )}
        <Toggle
          label={tr("notifications")}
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
