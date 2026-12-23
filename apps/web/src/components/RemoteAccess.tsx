import { settingsText } from "../i18n/messages/settings.ts";
import { tr } from "../i18n/text.ts";
import { region, date as calendarDate } from "../i18n/locale.ts";
import type {
  RemoteAccess as Access,
  HermesStatus,
  PairedDevice,
  RemoteAddress as RemoteAddressInfo,
} from "@moonagentic/protocol";
import { navigate } from "../router.ts";
import { HERMES_AVATAR } from "../hermes.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import { connection } from "../connection.ts";
import {
  addressText,
  installHint,
  pairLink,
  remoteAdvice,
  runsInstalled,
  seenAgo,
  shownCode,
} from "../remote.ts";
import { ChoiceRow } from "../v2/ChoiceRow.tsx";
import { PrefSection } from "../v2/Pref.tsx";
import { Glyph, I } from "../v2/I.tsx";
import { Sheet } from "../v2/Sheet.tsx";
import { type Confirmation, ConfirmDialog } from "./ConfirmDialog.tsx";

/** Copies text, also on a page opened over plain HTTP, where the clipboard API is missing. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      // nothing copied: the link stays on screen to be copied by hand
    }
    area.remove();
    return copied;
  }
}

/** A QR code drawn from the link itself, on white so that any camera reads it. */
function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const code = encode(text, { ecc: "M", border: 0 });
    let d = "";
    code.data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      });
    });
    return { size: code.size, path: d };
  }, [text]);
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={settingsText("pairingQrCode")}
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}

/** Seen this recently, a device counts as online. */
const ONLINE_MS = 5 * 60_000;

/** How an address reaches this computer, in a few plain words. */
function addressWords(address: RemoteAddressInfo): { text: string; warn?: true } {
  if (address.public) return { text: settingsText("openWholeInternetThroughFunnel"), warn: true };
  if (address.kind === "tailscale-https") {
    return { text: settingsText("goesThroughTailscaleEncryptedEnd") };
  }
  if (address.kind === "tailscale")
    return { text: settingsText("goesThroughTailscaleWithoutHttps") };
  return { text: settingsText("localNetworkNotEncrypted"), warn: true };
}

/**
 * How to open this MoonAgentic from another device. Everything shown is what the server
 * finds when asked: an address is listed only if it answers.
 */
export function RemoteAccess({ hermes }: { hermes?: HermesStatus | null }) {
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  // The paired devices; `null` on a paired device, which cannot see or change them.
  const [devices, setDevices] = useState<PairedDevice[] | null | undefined>(undefined);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [justPaired, setJustPaired] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    // Unknown until the server says: nothing of the computer's own part is shown before.
    connection
      .devices()
      .then(setDevices, (e: unknown) =>
        setDevicesError(e instanceof Error ? e.message : String(e)),
      );
  }, []);
  // While a code is shown: the time left moves on, and the list is asked again, so the new
  // device shows up as soon as it pairs.
  const known = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= pairing.expiresAt) return setPairing(null);
      connection.devices().then(
        (list) => {
          if (!list) return;
          setDevices(list);
          const added = list.find((d) => !known.current.has(d.id));
          if (added) {
            setJustPaired(added.name);
            setPairing(null);
          }
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [pairing]);
  const startPairing = () => {
    setPairError(null);
    setJustPaired(null);
    known.current = new Set((devices ?? []).map((d) => d.id));
    connection.startPairing().then(
      (started) => {
        setNow(Date.now());
        setPairing(started);
      },
      (e: unknown) => setPairError(e instanceof Error ? e.message : String(e)),
    );
  };
  const owner = devices !== null && devices !== undefined;
  const install = installHint(navigator.userAgent, runsInstalled());

  const load = useCallback(() => {
    setLoading(true);
    connection.remoteAccess().then(
      (found) => {
        setAccess(found);
        setError(null);
        setLoading(false);
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      },
    );
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  const address = access?.addresses.find((a) => a.url === picked) ?? access?.addresses[0];
  const link = address && pairing ? pairLink(address, pairing.code) : null;
  const advice = access ? remoteAdvice(access) : null;

  const copy = (text: string) => void copyText(text).then((ok) => setCopied(ok ? "ok" : "failed"));
  const canShare = typeof navigator.share === "function";

  const where = address ? addressWords(address) : null;
  const seenAt = Date.now();
  return (
    <>
      <PrefSection title={settingsText("address")}>
        {!access ? (
          <div className="it ro">
            <span className="tx">{error ?? tr("finding")}</span>
          </div>
        ) : address && where ? (
          access.addresses.length > 1 ? (
            <>
              <ChoiceRow
                title={settingsText("address")}
                text={where.text}
                label={settingsText("remoteAddress")}
                value={address.url}
                shown={address.url.replace(/^https?:\/\//, "")}
                choices={access.addresses.map((a) => ({
                  value: a.url,
                  label: `${addressText(a).label} · ${a.url.replace(/^https?:\/\//, "")}`,
                }))}
                onPick={setPicked}
              />
              <div className="it ro">
                <span className="tx">
                  <small className={where.warn ? "erx" : undefined}>
                    {address.url.replace(/^https?:\/\//, "")}
                  </small>
                </span>
                <button
                  className="mini press pfadd"
                  aria-label={settingsText("copyAddress")}
                  onClick={() => copy(address.url)}
                >
                  <I n="copies" s={14} />
                  {copied === "ok" && !pairing
                    ? settingsText("copied")
                    : copied === "failed" && !pairing
                      ? settingsText("impossible")
                      : tr("copy")}
                </button>
              </div>
            </>
          ) : (
            <div className="it ro">
              <span className="tx">
                <span className="mono">{address.url.replace(/^https?:\/\//, "")}</span>
                <small className={where.warn ? "erx" : undefined}>{where.text}</small>
              </span>
              <button
                className="mini press pfadd"
                aria-label={settingsText("copyAddress")}
                onClick={() => copy(address.url)}
              >
                <I n="copies" s={14} />
                {copied === "ok" && !pairing
                  ? settingsText("copied")
                  : copied === "failed" && !pairing
                    ? settingsText("impossible")
                    : tr("copy")}
              </button>
            </div>
          )
        ) : (
          <div className="it ro">
            <span className="tx">
              <span>{tr("noneFeminine")}</span>
              <small>{settingsText("moonagenticCanOnlyReachedComputer")}</small>
            </span>
          </div>
        )}
        {access && (!address || advice) && (
          <div className="it ro">
            <span className="tx">
              <small>
                {address
                  ? settingsText("betterAddressPossible")
                  : settingsText("onceReadyAppearsHere")}
              </small>
            </span>
            <button className="mini press" disabled={loading} onClick={load}>
              {loading ? tr("finding") : tr("refresh")}
            </button>
          </div>
        )}
        {access && error && (
          <div className="it ro">
            <span className="tx">
              <small className="mer">{error}</small>
            </span>
          </div>
        )}
      </PrefSection>
      {advice && (
        <PrefSection title={address ? settingsText("goFurther") : settingsText("turn2")}>
          <div className="it ro">
            <span className="tx">
              <small>{advice.text}</small>
            </span>
          </div>
          {advice.command && (
            <button
              className="it"
              aria-label={settingsText("copyCommand", advice.command)}
              onClick={() => copy(advice.command!)}
            >
              <span className="tx mono">{advice.command}</span>
              <I n="copies" s={16} />
            </button>
          )}
        </PrefSection>
      )}
      {devicesError && devices === undefined && (
        <div className="ins">
          <div className="it ro">
            <span className="tx">
              {settingsText("devices")}
              <small className="mer">{devicesError}</small>
            </span>
          </div>
        </div>
      )}
      {devices === null && (
        <div className="ins">
          <div className="it ro">
            <span className="tx">
              {tr("thisDevice")}
              {install && <small>{install}</small>}
            </span>
            <span className="okp">{settingsText("paired")}</span>
          </div>
        </div>
      )}
      {owner && (
        <>
          <PrefSection
            title={settingsText("pairedDevices")}
            action={
              address ? (
                <button
                  className="mini press pfadd"
                  aria-label={settingsText("pairDevice")}
                  onClick={startPairing}
                >
                  <I n="plus" s={14} />
                  {settingsText("pair")}
                </button>
              ) : undefined
            }
          >
            <button
              className="it"
              onClick={() => navigate({ name: "settings", section: "privacy" })}
            >
              <span className="tx">{settingsText("accessExpiryRemovalReceipts")}</span>
              <I n="right" s={15} />
            </button>
            {devices.length === 0 && (
              <div className="it ro">
                <span className="tx">
                  {tr("noneYet")}
                  <small>{settingsText("phoneConnectsScanningCodeNothing")}</small>
                </span>
              </div>
            )}
            {devices.map((d) => {
              const online =
                d.sessions !== undefined
                  ? d.sessions > 0
                  : !!d.lastSeen && seenAt - d.lastSeen < ONLINE_MS;
              return (
                <button
                  key={d.id}
                  className="it"
                  aria-label={settingsText("revoke", d.name)}
                  onClick={() =>
                    setConfirm({
                      title: settingsText("revoke2", d.name),
                      text: settingsText("willHavePairedAgain"),
                      action: settingsText("revoke3"),
                      run: async () => setDevices(await connection.revokeDevice(d.id)),
                    })
                  }
                >
                  <span className="tx">
                    {d.name}
                    <small>
                      {d.expiresAt && <>{settingsText("expires2", calendarDate(d.expiresAt))}</>}
                      {settingsText(
                        "paired2",
                        new Date(d.createdAt).toLocaleDateString(region(), {
                          day: "numeric",
                          month: "long",
                        }),
                      )}
                    </small>
                  </span>
                  <span className="rt">
                    {online ? (
                      <span className="dvon">{settingsText("online")}</span>
                    ) : d.lastSeen ? (
                      settingsText("seenAt", seenAgo(d.lastSeen, seenAt))
                    ) : (
                      settingsText("notHereYet")
                    )}
                    <I n="right" s={15} />
                  </span>
                </button>
              );
            })}
            {hermes?.connected && (
              <button
                className="it"
                onClick={() => navigate({ name: "settings", section: "hermes" }, { replace: true })}
              >
                <img className="hav" src={HERMES_AVATAR} alt="" width={28} height={28} />
                <span className="tx">
                  Hermes
                  <small>
                    Discord
                    {hermes.lastSeen
                      ? settingsText("seenSuffix", seenAgo(hermes.lastSeen, seenAt))
                      : ""}
                  </small>
                </span>
                <span className="rt">
                  <I n="right" s={15} />
                </span>
              </button>
            )}
            {pairError && (
              <div className="it ro">
                <span className="tx">
                  <small className="mer">{pairError}</small>
                </span>
              </div>
            )}
          </PrefSection>
          <div className="ins">
            <button
              className="it dng"
              onClick={() =>
                setConfirm({
                  title: settingsText("renewToken2"),
                  text: settingsText("otherWindowsOpenedOldLink"),
                  action: settingsText("renew"),
                  run: async () => void (await connection.renewToken()),
                })
              }
            >
              <span className="tx">
                {settingsText("renewComputersToken")}
                <small>{settingsText("ifThinkLinkHasSpread")}</small>
              </span>
            </button>
          </div>
        </>
      )}
      <Sheet
        open={!!(pairing && link) || !!justPaired}
        onClose={() => {
          setPairing(null);
          setJustPaired(null);
        }}
        title={settingsText("pairDevice")}
      >
        <div className="sbody">
          {pairing && link ? (
            <>
              <div className="qrw">
                <div className="qrc">
                  <QrCode text={link} />
                </div>
                <code className="pcode" aria-label={settingsText("pairingCode")}>
                  {shownCode(pairing.code)}
                </code>
                <span className="ppill">
                  <Glyph />
                  {settingsText(
                    "waitingMin",
                    Math.max(0, Math.ceil((pairing.expiresAt - now) / 60_000)),
                  )}
                </span>
              </div>
              <div className="rva">
                <button className="b2 soft press" onClick={() => copy(link)}>
                  <I n="copies" s={16} />
                  {copied === "ok"
                    ? tr("copied")
                    : copied === "failed"
                      ? settingsText("couldntCopy")
                      : settingsText("copyLink")}
                </button>
                {canShare && (
                  <button
                    className="b2 soft press"
                    onClick={() => void navigator.share({ url: link }).catch(() => undefined)}
                  >
                    <I n="share" s={16} />
                    {settingsText("share")}
                  </button>
                )}
              </div>
            </>
          ) : (
            justPaired && (
              <div className="pok" role="status">
                <span className="pokc">
                  <I n="check" s={30} />
                </span>
                <b>{settingsText("paired3", justPaired)}</b>
              </div>
            )
          )}
        </div>
      </Sheet>
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </>
  );
}
