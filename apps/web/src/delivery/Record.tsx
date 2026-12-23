import { appText } from "../i18n/messages/app.ts";
import { english, stamp, number as formatNumber } from "../i18n/locale.ts";
import { tr } from "../i18n/text.ts";
import { deliveryText } from "../i18n/messages/delivery.ts";
import type { BranchGraph, ControlLine, ReleaseSummary } from "@moonagentic/protocol/delivery";
import { useState, type ReactNode } from "react";
import { planMerges, releaseState } from "./planner.ts";
export function Link({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a className="detail-link" target="_blank" rel="noopener noreferrer" href={url}>
      {children}
    </a>
  );
}
export function Synthesis({ text }: { text: string }) {
  const [edit, setEdit] = useState(text);
  const [note, setNote] = useState("");
  return (
    <section className="detail-card">
      <label>
        {deliveryText("summary")}
        <textarea
          value={edit}
          rows={8}
          onChange={(e) => {
            setEdit(e.target.value);
            setNote("");
          }}
        />
      </label>
      <div className="detail-actions">
        <button
          className="b2 ink press"
          disabled={!edit.trim()}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(edit);
              setNote(deliveryText("copied"));
            } catch {
              setNote(deliveryText("select"));
            }
          }}
        >
          {deliveryText("copy")}
        </button>
        <button
          className="b2 soft press"
          disabled={text === edit}
          onClick={() => {
            setEdit(text);
            setNote("");
          }}
        >
          {deliveryText("reset")}
        </button>
      </div>
      <small role="status">{note || deliveryText("note")}</small>
    </section>
  );
}
export function Branches({
  data,
  onCheck,
}: {
  data: BranchGraph;
  onCheck: (n: number, head: string) => void;
}) {
  const plan = planMerges(data);
  return (
    <>
      <div className="detail-card">
        {plan.cycles.length ? (
          <>
            <h3>{deliveryText("cycle")}</h3>
            {plan.cycles.map((line, i) => (
              <p key={i}>{line.map((n) => "#" + n).join(" → ")}</p>
            ))}
          </>
        ) : plan.suspend ? (
          <h3>{deliveryText("incomplete")}</h3>
        ) : plan.next.length ? (
          <>
            <h3>{deliveryText("first", plan.next[0]!.number)}</h3>
            {plan.next.length > 1 && (
              <p>
                {deliveryText("others")}{" "}
                {plan.next
                  .slice(1)
                  .map((n) => "#" + n.number)
                  .join(", ")}
              </p>
            )}
          </>
        ) : (
          <p>{data.open.length ? deliveryText("noCandidate") : deliveryText("noOpen")}</p>
        )}
        <small>{deliveryText("order")}</small>
        <details>
          <summary>{deliveryText("link")}</summary>
          {deliveryText("instructions")}{" "}
          <code>{english() ? "Depends on #12, #18" : appText("depends1218")}</code>
          {deliveryText("older")}
        </details>
      </div>
      {plan.order.map((p) => (
        <article key={p.number} className="detail-card">
          <h4>
            <Link url={p.url}>
              #{p.number} · {p.title}
            </Link>
          </h4>
          <p>
            {p.branch} → {p.base}
            {p.fork ? deliveryText("fork") : ""}
          </p>
          {p.blocked && <b>{deliveryText(`blocked_${p.blocked}`)}</b>}
          {plan.links.get(p.number)?.map((e) => (
            <p key={e.kind + e.number}>
              {e.kind === "declared" ? deliveryText("declared") : deliveryText("stack")} · #
              {e.number} ·{" "}
              {e.unknown
                ? deliveryText("unknownState")
                : e.merged
                  ? deliveryText("merged")
                  : deliveryText("before")}
            </p>
          ))}
          {[...(plan.risks.get(p.number) ?? [])].map(([n, paths]) => (
            <details key={n}>
              <summary>
                {deliveryText("risk", n)} · {formatNumber(paths.length)} {deliveryText("shared")}
              </summary>
              <pre>{paths.join("\n")}</pre>
            </details>
          ))}
          {!!p.omitted && (
            <small>
              {deliveryText("limited")} {formatNumber(p.omitted)}{" "}
              {deliveryText(p.omitted === 1 ? "omittedOne" : "omitted")}
            </small>
          )}
          <button className="b2 soft press" onClick={() => onCheck(p.number, p.head)}>
            {deliveryText("checksOf", p.number)}
          </button>
        </article>
      ))}
    </>
  );
}
const status = {
  get unknown() {
    return deliveryText("unknown");
  },
  get waiting() {
    return tr("ongoing");
  },
  get success() {
    return deliveryText("passed");
  },
  get failure() {
    return tr("failure");
  },
  get skipped() {
    return deliveryText("skipped");
  },
};
const rule = {
  get unknown() {
    return deliveryText("unknownRule");
  },
  get required() {
    return deliveryText("required");
  },
  get optional() {
    return deliveryText("optional");
  },
};
export function Checks({ checks, head }: { checks: ControlLine[]; head?: string }) {
  if (!checks.length) return <p>{deliveryText("noChecks")}</p>;
  return (
    <>
      {checks.map((c, i) => (
        <article key={i} className="detail-card">
          <h4>
            {c.name} · {status[c.head && c.head === head ? c.status : "unknown"]}
          </h4>
          <span>
            {rule[c.obligation]}
            {c.provider ? " · " + c.provider : ""}
          </span>
          <code>{c.head || deliveryText("noRevision")}</code>
          <small>
            {c.attempt ? deliveryText("attempt", c.attempt) : deliveryText("noAttempt")}
            {c.at ? " · " + stamp(c.at) : ""}
          </small>
          {c.url ? (
            <Link url={c.url}>{deliveryText("logs")}</Link>
          ) : (
            <small>{deliveryText("noLog")}</small>
          )}
        </article>
      ))}
    </>
  );
}
export function Release({ data }: { data: ReleaseSummary }) {
  const { gaps, platforms } = releaseState(data);
  const summary = [
    data.tag + " · " + data.title,
    data.url,
    data.commit || deliveryText("noTaggedCommit"),
    gaps.length ? deliveryText("verify") + gaps.join(" / ") : deliveryText("available"),
    ...platforms.flatMap((p) =>
      p.files.map(
        (f) => p.label + " · " + f.name + " · " + f.url + (f.digest ? " · " + f.digest : ""),
      ),
    ),
    data.body,
  ]
    .filter(Boolean)
    .join("\n\n");
  return (
    <>
      <section className="detail-card">
        <h3>
          {data.tag} · {gaps.length ? deliveryText("toReview") : deliveryText("complete")}
        </h3>
        <p>
          {deliveryText("branch")} {data.head}
        </p>
        <p>
          {deliveryText("merge")} {data.merge || deliveryText("missing")}{" "}
          {data.merged && stamp(data.merged)}
        </p>
        <p>Tag · {data.commit || deliveryText("notFound")}</p>
        {data.page && (
          <Link url={data.page}>
            {data.published
              ? deliveryText("published") + stamp(data.published)
              : deliveryText("releasePage")}
          </Link>
        )}
        {!!gaps.length && (
          <ul>
            {gaps.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        )}
      </section>
      {platforms.map((p) => (
        <article className="detail-card" key={p.label}>
          <h4>
            {p.label} ·{" "}
            {p.files.length
              ? deliveryText(p.files.length === 1 ? "listed" : "listedMany")
              : deliveryText("missingFile")}
          </h4>
          {p.files.map((f) => (
            <div key={f.url}>
              <Link url={f.url}>{f.name}</Link> · {formatNumber(f.size)}{" "}
              {deliveryText(f.size === 1 ? "byte" : "bytes")}
              <br />
              <small>{f.digest ?? deliveryText("noDigest")}</small>
            </div>
          ))}
        </article>
      ))}
      <small>{deliveryText("digest")}</small>
      <details>
        <summary>
          {deliveryText("tagChecks")} {data.checks.length}
        </summary>
        <Checks head={data.commit} checks={data.checks} />
      </details>
      <Synthesis text={summary} />
    </>
  );
}
