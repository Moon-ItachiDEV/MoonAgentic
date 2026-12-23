import { appText } from "../i18n/messages/app.ts";
import { tr } from "../i18n/text.ts";
import type { AgentInfo, Thread } from "@moonagentic/protocol";
import { useEffect, useRef, useState } from "react";
import { connection } from "../connection.ts";
import { copyDiagnosticText } from "../diagnostics.ts";
import { guardJournalAgainstLock, logMarkdown } from "../log.ts";
import { I } from "../v2/I.tsx";
import { Markdown } from "./Markdown.tsx";

/**
 * « /log » in the chat: what the server wrote about this conversation and its latest lines,
 * read as a page and copied as it is, to paste to an agent. Read once when asked: it does not
 * change while it is read.
 */
export function LogCard(props: {
  thread: Thread | undefined;
  threads: Thread[];
  agents: AgentInfo[];
  /** Changes on each « /log »: the journal is read again. */
  asked: number;
  onClose: () => void;
}) {
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  // What the conversation was when it was asked, not what it becomes while it is read.
  const facts = useRef(props);
  facts.current = props;
  const threadId = props.thread?.id;
  useEffect(() => {
    let live = true;
    setText(undefined);
    setError(undefined);
    setCopied(false);
    connection.journal(threadId).then(
      (journal) => {
        if (!live) return;
        const safe = guardJournalAgainstLock(journal, threadId, connection.getState());
        if (!safe) {
          facts.current.onClose();
          return;
        }
        const { thread, threads, agents } = facts.current;
        setText(logMarkdown({ journal: safe, thread, threads, agents }));
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [threadId, props.asked]);

  const copy = async () => {
    if (!text) return;
    const ok = await copyDiagnosticText(text);
    if (!ok) {
      connection.notify(appText("couldntCopyDevice"));
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section
      className="dc logc"
      aria-label={appText("log")}
      // Like the cards of requests: a press here leaves the composer's focus where it was.
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest(".lgb")) e.preventDefault();
      }}
    >
      <header className="hd">
        <span className="pill">{appText("log")}</span>
        <span className="sp" />
        <button className="cp press" disabled={!text} onClick={() => void copy()}>
          <I n={copied ? "check" : "copies"} s={15} />
          {copied ? tr("copied") : tr("copy")}
        </button>
        <button className="ib press" aria-label={appText("closeLog")} onClick={props.onClose}>
          <I n="x" s={16} />
        </button>
      </header>
      <div className="lgb a">
        {error ? (
          <p className="lge">{error}</p>
        ) : text ? (
          <Markdown text={text} />
        ) : (
          <p className="lgw">{appText("reading2")}</p>
        )}
      </div>
    </section>
  );
}
